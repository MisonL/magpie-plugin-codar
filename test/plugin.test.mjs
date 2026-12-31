// The plugin against a fake Codar: every request goes to a stub, nothing here
// talks to speedai. Fixtures follow the clock, so they don't expire on a day.

import { test } from "node:test"
import assert from "node:assert/strict"
import crypto from "node:crypto"
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { execFileSync as execFile } from "node:child_process"
import { createServer } from "node:net"
import { homedir, tmpdir } from "node:os"
import { join, sep } from "node:path"
import { request as httpRequest } from "node:http"
import net from "node:net"

import { CodarPlugin } from "../index.mjs"
import { cutQuoted, refusalSaid, testables } from "../lib/internal.mjs"
import * as mod from "../index.mjs"
import { CATALOG } from "../lib/catalog.mjs"

const {
  codeOf,
  tokenOf,
  usernameOf,
  expiresAt,
  expired,
  modelOf,
  agentPointsOf,
  catalogOf,
  protocolOf,
  mergeModel,
  humanSecs,
  safeTime,
  secsOf,
  checkinWaitSecs,
  saidBy,
  errorCodeOf,
  restricted,
  retryAfterOf,
  signStateOf,
  runningActivities,
  freeModelOf,
  scrubLine,
  scrubShapes,
  cutKey,
  echoesKey,
  echoesIn,
  WINDOWS_OF,
  decodedCarriesKey,
  cutProjected,
  flatten,
  encodedRun,
  splitAcross,
  signMessage,
  scrub,
  apiBase,
  cut,
  readAnswer,
  payloadOf,
  request,
  appToken,
  configPath,
  shownPath,
  cleanText,
  pickOf,
  balanceOf,
  unwrapped,
  magicKeys,
  baseURL,
  ALREADY_CLAIMED,
  MAX_MODELS,
  MAX_ANSWER_BYTES,
  MAX_SCRUB_CHARS,
  login,
  refreshToken,
  LOGIN_PATH,
  REFRESH_PATH,
} = testables
// Nothing in this file may reach the Go proxy: several tests stub
// globalThis.fetch directly rather than through withFetch, and on a machine
// with a built native/bin the proxy would answer them instead — the stubs
// would be bypassed and the requests would go to the real vendor.
testables.nativeFetch = null
// The loader answers a fetch of its own (chatTransport), and that one is the
// native chat path, read from its own holder: the null above does not reach
// it. Nulled too, so a loader's fetch stays on the host's fetch here — the
// test that calls one relies on exactly that.
testables.chatFetch = null

// ANTHROPIC_ID is a model id the embedded catalog lists today, named once so
// that regenerating catalog.mjs (a model the vendor retires, another it adds)
// does not turn a dozen tests red over a name. The tests that care about the
// vendor's own list ask the catalog which id carries the property they need,
// instead of pinning one the vendor may drop.
const ANTHROPIC_ID = CATALOG.find((m) => m.protocol === "anthropic_messages").id
// LISTED_ID is a chat model the embedded catalog lists today, for the tests
// whose point is "a model the catalog knows" (the merge keeps what the user
// added and drops what the vendor dropped; the config hook lists the
// catalog). Asking the catalog, as with ANTHROPIC_ID, keeps a regeneration
// from turning those red over a retired name.
const LISTED_ID = (CATALOG.find((m) => m.protocol === "openai_chat_completions" && m.input?.includes("image")) ?? CATALOG[0]).id

// mkToken is a JWT-shaped string with the claims the plugin reads.
const mkToken = (claims) => {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url")
  return `${b64({ alg: "HS256", typ: "JWT" })}.${b64(claims)}.sig`
}
const TOKEN = mkToken({ username: "user_1", exp: Math.floor(Date.now() / 1000) + 86400 })
const auth = async () => ({ type: "api", key: TOKEN })

// withFetch stubs global fetch for the duration of fn, answering by URL. A
// route key is "METHOD /path" or just "/path": requests are routed on the
// method and the whole URL, so a test can tell a POST to one host from a GET
// to another — the plugin's core design divides the two hosts and the two
// verbs, and a stub that matched on a path substring alone could not see
// either go wrong (nor tell /v1/daily-sign from /v1/daily-sign/status).
// A key with no method matches any method; a key starting with "http" is
// the whole URL (host included).
async function withFetch(routes, fn) {
  // The vendor's catalog is held per account for five minutes; a fixture's
  // answer must not be the next fixture's answer.
  testables.resetCatalogCache?.()
  // One fixture's "too early to renew" note must not answer the next.
  testables.resetEarlyRenewal?.()
  const real = globalThis.fetch
  // Every test in this file runs with the native transport off (see the top),
  // so a developer with a built native/bin does not see these routes bypassed.
  assert.equal(testables.nativeFetch, null, "withFetch ran with the native transport enabled")
  const calls = []
  const routesAt = Object.entries(routes).map(([key, answer]) => {
    const cut = key.indexOf(" ")
    const named = cut > 0 && /^[A-Z]+$/.test(key.slice(0, cut))
    return { method: named ? key.slice(0, cut) : "", url: named ? key.slice(cut + 1) : key, answer }
  })
  globalThis.fetch = async (url, init) => {
    // The plugin's guarded fetch hands the runtime's fetch a Request (guarded.mjs
    // says why); a fetch that reads a URL reads it the way a fetch does.
    const given = url instanceof Request ? url.url : url
    const u = String(given)
    const parsed = new URL(u)
    // A Request carries its own method, and guardedFetch hands the runtime's
    // fetch exactly that: reading init alone called a POST to a chat path a
    // GET, so a route keyed "POST /v1/chat/completions" never matched
    // (2026-12-04).
    const method = String(init?.method ?? (url instanceof Request ? url.method : "GET")).toUpperCase()
    calls.push({ url: u, method, init })
    for (const r of routesAt) {
      if (r.method && r.method !== method) continue
      const hit = r.url.startsWith("http") ? u === r.url : parsed.pathname === r.url
      if (!hit) continue
      if (typeof r.answer === "function") return r.answer(u, init)
      if (r.answer instanceof Response) return r.answer
      return new Response(JSON.stringify(r.answer.body ?? r.answer), { status: r.answer.status ?? 200, headers: { "Content-Type": "application/json" } })
    }
    return new Response(JSON.stringify({ detail: "Not Found" }), { status: 404 })
  }
  try {
    return await fn(calls)
  } finally {
    globalThis.fetch = real
  }
}

test("a token's claims give the account name and the expiry", () => {
  assert.equal(usernameOf(TOKEN), "user_1")
  assert.ok(expiresAt(TOKEN) > Date.now())
  assert.equal(payloadOf("not a jwt"), null)
  assert.equal(usernameOf("garbage"), "")
  // the claim is a string or it is nothing: a number sent as the account in
  // every request body is not something the vendor's client would have read
  const numeric = (v) => mkToken({ username: v, exp: Math.floor(Date.now() / 1000) + 600 })
  assert.equal(usernameOf(numeric(123)), "", "a number is not an account name")
  assert.equal(usernameOf(numeric(null)), "")
  assert.equal(usernameOf(numeric({ name: "u" })), "")

  // A token that names no expiry. The saved record carries `expires: 0` for it
  // (`signedInToken`, index.mjs), which is *not* the epoch to this plugin: 0 is
  // "not stated", so the credential is not treated as lapsed and no road reads
  // that zero back as a date. What magpie does with the field cannot be re-read
  // here (no `assets/kernel.js` in the installed app, 2026-12-31 review); the
  // reading this file carries is the one measured against host.js on 2026-12-22
  // — "a token that states no exp keeps 0, which the host reads as no renewal
  // due" — and a field omitted outright is the same zero to that reader, which is
  // why the shape is pinned as measured rather than prettified.
  const noExp = mkToken({ username: "user_1" })
  assert.equal(expiresAt(noExp), 0, "no claim, no date")
  assert.equal(expired(noExp), false, "and 0 is not 'already expired' on any road here")
  const hugeExp = mkToken({ username: "user_1", exp: 1e300 })
  assert.equal(expiresAt(hugeExp), 0, "a date the calendar cannot write is the same no-date answer")
  assert.equal(expired(hugeExp), false, "and it does not make the credential dead")
})

// A key with anything but visible ASCII would make fetch throw with the whole
// value in the message ("…is an invalid header value"), which magpie logs and
// shows on the card. tokenOf refuses it before it can be echoed.
test("only a key made of visible ASCII is one we can send", () => {
  assert.equal(tokenOf({ type: "api", key: "  eyJabc.def.ghi  " }), "eyJabc.def.ghi")
  assert.equal(tokenOf({ type: "api", key: "eyJ\u200babc" }), "")
  assert.equal(tokenOf({ type: "api", key: "a\nb" }), "")
  assert.equal(tokenOf({ type: "api", key: "a\u00e9b" }), "")
  assert.equal(tokenOf({ type: "api", key: "   " }), "")
  // a key spelled wholly in character references or escapes is not a key: the
  // roads that recognise a credential decode these shapes, so sending one hands
  // the vendor a string it can only answer 401 to (2026-12-31 review). One
  // escape inside a real key still goes out as it was written.
  assert.equal(tokenOf({ type: "api", key: "&#115;&#107;&#45;&#116;&#111;&#107;" }), "", "an entity run is no key")
  assert.equal(tokenOf({ type: "api", key: "&#x73;&#x6b;" }), "", "and so is the hex spelling of it")
  assert.equal(tokenOf({ type: "api", key: "%73%6b%2d%74%6f%6b" }), "", "a percent run is no key")
  assert.equal(tokenOf({ type: "api", key: "sk%73%6b%2d" }), "sk%73%6b%2d", "one escape inside a key is kept")
  // an oauth sign-in (what a login or a renewal saves) carries the token
  // under access; one saved before that field existed has it under refresh
  assert.equal(tokenOf({ type: "oauth", access: " eyJabc.def.ghi ", refresh: "other" }), "eyJabc.def.ghi")
  assert.equal(tokenOf({ type: "oauth", refresh: "eyJabc.def.ghi" }), "eyJabc.def.ghi")
  assert.equal(tokenOf({ type: "oauth", key: "eyJabc.def.ghi" }), "")
  assert.equal(tokenOf({ type: "oauth", access: "aéb" }), "")
  assert.equal(tokenOf(null), "")
})

// The password sign-in: the account's own name and password go to the
// vendor's /v1/login once, and what the host gets back is a token in the
// shape it renews (access/refresh/expires). The password must reach nothing
// else — not the saved sign-in, not the text of a failure.
test("a password sign-in hands over a renew-able token and never the password", async () => {
  const fresh = mkToken({ username: "user_2", exp: Math.floor(Date.now() / 1000) + 604800 })
  const p = await CodarPlugin()
  const r = await withFetch({ "POST /v1/login": { body: { code: 200, token: fresh, username: "user_2" } } }, async (calls) => {
    const out = await p.auth.methods.find((x) => x.label === "科搭账号密码登录").authorize({ username: " user_2 ", password: "s3cret-pass" })
    assert.equal(calls.length, 1)
    assert.equal(calls[0].url, `https://api.kuaipaper.com${LOGIN_PATH}`)
    const sent = JSON.parse(calls[0].init.body)
    assert.equal(sent.username, "user_2", "the name reaches the vendor trimmed")
    assert.equal(sent.password, "s3cret-pass")
    return out
  })
  assert.equal(r.type, "success")
  assert.equal(r.access, fresh)
  assert.equal(r.refresh, fresh, "without refresh the host would keep a bare api key and never renew it")
  assert.equal(r.expires, expiresAt(fresh), "expires is the token's own exp, so the host renews before it")
  assert.ok(!JSON.stringify([r.access, r.refresh, r.key ?? "", r.metadata ?? {}]).includes("s3cret-pass"), "the password is kept nowhere")

  // and the failure path the name also promises: the host keeps this line and
  // shows it, so a vendor that quotes the password back must not reach either.
  // Deleting the two scrubLine calls left this test green, because only the
  // success path ran (found by mutation, 2026-12-02).
  await withFetch(
    { "POST /v1/login": { status: 400, body: { code: 400, message: "Wrong password s3cret-pass" } } },
    async () => {
      const out = await p.auth.methods.find((x) => x.label === "科搭账号密码登录").authorize({ username: "user_2", password: "s3cret-pass" })
      assert.equal(out.type, "failed", "a refused sign-in was not a refusal")
      assert.equal(String(out.error).includes("s3cret-pass"), false, `the refusal showed the password: ${out.error}`)
    },
  )
})

test("an IP-check refusal leaves no state for a later sign-in to pick up", async () => {
  // The handover is gone: the host passes only { signal } to authorize (both
  // 0.1.4824 and 0.1.4940), so a page cannot prove which account slot it
  // belongs to, and the temp token could be spent by another account's page
  // and saved under it (2026-11-27 review). Two refusals in a row, and a page
  // opened after them, must see the ordinary tabs — twice, with nothing
  // carried between.
  const temp = mkToken({ username: "user_state", exp: Math.floor(Date.now() / 1000) + 600 })
  const p = await CodarPlugin()
  const password = p.auth.methods.find((x) => x.label === "科搭账号密码登录")
  const sms = p.auth.methods.find((x) => x.label === "科搭OAuth登录")
  for (let i = 0; i < 2; i++) {
    await withFetch(
      { "POST /v1/login": { body: { code: 201, status: "ip_verify_required", message: "当前账号需要安全验证", username: "user_state", phone: "13800138000", token: temp } } },
      async () => {
        const out = await password.authorize({ username: "user_state", password: "pw" })
        assert.equal(out.type, "failed")
        assert.match(out.error, /科搭 App/)
      },
    )
    const ctl = new AbortController()
    const page = await sms.authorize({}, { signal: ctl.signal })
    try {
      const html = await (await fetch(page.url)).text()
      assert.equal(/科搭短信安全验证/.test(html), false, `refusal ${i + 1} left a handover behind`)
      assert.match(html, /扫码登录/, "the page is the ordinary two tabs")
      assert.match(html, /手机号登录/)
    } finally {
      ctl.abort()
    }
  }
})

test("a password sign-in that wants an SMS check names the way that works", async () => {
  const p = await CodarPlugin()
  const wantsSms = await withFetch(
    { "POST /v1/login": { body: { code: 201, status: "ip_verify_required", message: "当前账号需要安全验证", username: "user_2", phone: "138****0000", token: "temp" } } },
    async () => p.auth.methods.find((x) => x.label === "科搭账号密码登录").authorize({ username: "user_2", password: "s3cret-pass" }),
  )
  assert.equal(wantsSms.type, "failed")
  assert.match(wantsSms.error, /短信安全验证/)
  // The IP check is finished in Codar's own app now: the temp token the
  // refusal carried is not kept, because the host does not say which account
  // slot is asking and a handover could be saved under another account
  // (2026-11-27 review; magpie 0.1.4824 and 0.1.4940 pass only { signal }).
  assert.match(wantsSms.error, /科搭 App/, "it says where the check is finished")
  assert.match(wantsSms.error, /科搭账号密码登录/, "and that the password sign-in is the one to retry")
  assert.equal(/科搭OAuth登录/.test(wantsSms.error), false, "it no longer promises the OAuth page will open the check")
  assert.ok(!wantsSms.error.includes("s3cret-pass"), "the password never appears in what the card shows")

  // the vendor's own sentence for a wrong account or password
  const wrong = await withFetch(
    { "POST /v1/login": { status: 404, body: { code: 404, message: "用户名或密码错误", is_new: false } } },
    async () => p.auth.methods.find((x) => x.label === "科搭账号密码登录").authorize({ username: "user_2", password: "wrong" }),
  )
  assert.equal(wrong.type, "failed")
  assert.equal(wrong.error, "用户名或密码错误")

  // A refusal that is not the IP check can still hand over a token and quote
  // it in the vendor's sentence; the card is the host's to draw, so the token
  // never reaches it — the shape rules cut an opaque run, a JWT and a
  // named-credential spelling alike.
  for (const temp of ["q7z9x2v5b8n1m4k3j6h0g9f8d7s6a7b8c9d0", mkToken({ username: "user_2", exp: 1 }).slice(0, 40)]) {
    const quoted = await withFetch(
      { "POST /v1/login": { status: 403, body: { code: 403, message: `凭证 token=${temp} 不可用`, token: temp } } },
      async () => p.auth.methods.find((x) => x.label === "科搭账号密码登录").authorize({ username: "user_2", password: "s3cret-pass" }),
    )
    assert.equal(quoted.type, "failed")
    assert.ok(!quoted.error.includes(temp), "the temp token is not in what the card shows")
  }
})

test("a failed renewal hands the host a sentence, not the answer that carried the token", async () => {
  // An ApiError keeps the vendor's parsed answer on an enumerable `body`, and
  // the renewal hook rethrew the same error after cutting only its message: a
  // vendor that echoed the token into a field of that answer put it where the
  // sentence's cutting could not reach (2026-11-27 review).
  const p = await CodarPlugin()
  const live = await auth()
  await withFetch(
    {
      "POST /v1/token/refresh": {
        status: 503,
        body: { detail: `service unavailable for ${TOKEN}`, echo: TOKEN, nested: { token: TOKEN } },
      },
    },
    async () => {
      await assert.rejects(p.auth.refresh(live), (e) => {
        assert.equal(e.body, undefined, "the vendor's parsed answer crossed into the host")
        assert.equal(e.message.includes(TOKEN), false, `the token survived in the message: ${e.message}`)
        assert.match(e.message, /service unavailable/, "the sentence itself was lost")
        return true
      })
    },
  )
})

test("a renewal refused with a policy sentence says it, not the envelope's success word", async () => {
  // refreshToken maps a 200 policy body to the policy sentence, but a 403
  // threw before that reader ran, and the hook scrubbed the envelope's own
  // 「登录成功」 as the renewal error (2026-12-22 re-review).
  const p = await CodarPlugin()
  const live = await auth()
  const GATE = "This login credential is restricted to Codar. Use an API key for other clients."
  const RESTRICTED = "API access is restricted. Please contact Codar support."
  for (const [label, body, code, shown] of [
    ["gate", { message: "登录成功", detail: { code: "client_not_supported", message: GATE } }, "client_not_supported", /科搭限制登录凭据|client_not_supported/],
    ["restriction", { message: "登录成功", detail: { code: "account_restricted", message: RESTRICTED } }, "account_restricted", /账号 API 访问受限/],
  ]) {
    await withFetch({ "POST /v1/token/refresh": { status: 403, body } }, async () => {
      await assert.rejects(p.auth.refresh(live), (e) => {
        assert.equal(e.code, code, `${label}: the policy code is kept`)
        assert.match(e.message, shown, `${label}: and the policy sentence is the error`)
        assert.notEqual(e.signIn, "expired", `${label}: not an expired sign-in`)
        return true
      })
    })
  }
  // inside a body whose own words say the renewal is early: the early hand-back
  // ran before the policy check and returned the token as if renewed
  await withFetch(
    { "POST /v1/token/refresh": { status: 200, body: { code: 400, message: "Token is not close to expiration", detail: { code: "account_restricted", message: RESTRICTED } } } },
    async () => {
      await assert.rejects(p.auth.refresh(live), (e) => {
        assert.equal(e.code, "account_restricted", "the policy code is kept")
        assert.match(e.message, /账号 API 访问受限/, "and the policy sentence is the error")
        return true
      })
    },
  )
})

test("a renewal the vendor says is early is not a failure", async () => {
  // Measured 2026-12-07: /v1/token/refresh answers 400 "Token is not close to
  // expiration" for a token that has not neared its exp. Nothing failed and
  // nothing rotated, so the same token is the true answer; throwing showed the
  // host a refusal for a renewal that did not need to happen, which reads as a
  // broken sign-in.
  const p = await CodarPlugin()
  const live = await auth()
  const given = await withFetch(
    { "POST /v1/token/refresh": { status: 400, body: { message: "Token is not close to expiration" } } },
    async (calls) => {
      const first = await p.auth.refresh(live)
      // The host's five-minute lead calls this hook from every request that
      // finds the token due; a guaranteed-refused POST each time is what the
      // short memory prevents (2026-12-20 review).
      const second = await p.auth.refresh({ ...live })
      assert.equal(calls.length, 1, `the vendor was asked ${calls.length} times for one early renewal`)
      assert.equal(second.access, TOKEN, "the remembered answer is the same token")
      return first
    },
  )
  assert.equal(given.type, "success", "the hook answers with a sign-in result, not an error")
  assert.equal(given.access, TOKEN, "and hands back the same token it was given")
  assert.equal(given.expires, expiresAt(TOKEN), "with the expiry it already had")
})

test("two renewals of one token share a single request", async () => {
  // The host calls the renewal hook from whatever request found the token due,
  // and two of those can arrive together. Whether this vendor retires a token
  // as it renews it has not been measured; if it does, the second call would
  // present one already dead, read 401, and the host would mark the account
  // signed out while the first call's token sat in its hand (2026-12-02
  // review). One POST, one answer, both callers.
  const next = mkToken({ username: "user_1", exp: Math.floor(Date.now() / 1000) + 604800 })
  const p = await CodarPlugin()
  const live = { type: "oauth", access: TOKEN, refresh: TOKEN, expires: expiresAt(TOKEN) }
  await withFetch({ "POST /v1/token/refresh": { body: { code: 200, token: next } } }, async (calls) => {
    const [a, b] = await Promise.all([p.auth.refresh(live), p.auth.refresh({ ...live })])
    assert.equal(calls.length, 1, `the vendor was asked ${calls.length} times for one token`)
    assert.equal(a.access, next)
    assert.equal(b.access, next, "the second caller got the same renewal")
  })
})

test("a shared renewal that fails says so to every caller, and a later one is a new request", async () => {
  // The shared answer carries the failure too: a caller that joined a doomed
  // renewal must not be left waiting on it, and the entry must not survive —
  // the next renewal of this token is a new request rather than a replay of
  // the old error.
  const next = mkToken({ username: "user_1", exp: Math.floor(Date.now() / 1000) + 604800 })
  const p = await CodarPlugin()
  const live = { type: "oauth", access: TOKEN, refresh: TOKEN, expires: expiresAt(TOKEN) }
  let attempt = 0
  await withFetch(
    {
      "POST /v1/token/refresh": () =>
        ++attempt === 1
          ? new Response(JSON.stringify({ detail: "busy" }), { status: 503, headers: { "Content-Type": "application/json" } })
          : new Response(JSON.stringify({ code: 200, token: next }), { status: 200, headers: { "Content-Type": "application/json" } }),
    },
    async (calls) => {
      const results = await Promise.allSettled([p.auth.refresh(live), p.auth.refresh({ ...live })])
      assert.equal(calls.length, 1, "one request for the first pair")
      assert.equal(results[0].status, "rejected")
      assert.equal(results[1].status, "rejected", "the joiner saw the same failure rather than none")
      const out = await p.auth.refresh(live)
      assert.equal(calls.length, 2, "a later renewal asked again instead of replaying the error")
      assert.equal(out.access, next)
    },
  )
})

test("a renewal keeps the sign-in ahead of its exp, and a refused one marks it expired", async () => {
  const next = mkToken({ username: "user_1", exp: Math.floor(Date.now() / 1000) + 604800 })
  const p = await CodarPlugin()
  const live = { type: "oauth", access: TOKEN, refresh: TOKEN, expires: expiresAt(TOKEN) }
  const renewed = await withFetch({ "POST /v1/token/refresh": { body: { code: 200, token: next } } }, async (calls) => {
    const out = await p.auth.refresh(live)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].url, `https://api.kuaipaper.com${REFRESH_PATH}`)
    assert.equal(calls[0].init.headers.Authorization, `Bearer ${TOKEN}`, "the current token is what is renewed")
    return out
  })
  assert.equal(renewed.access, next)
  assert.equal(renewed.refresh, next)
  assert.equal(renewed.expires, expiresAt(next))

  // the vendor's 401 on the refresh is "signed out", not a failed renew to retry
  await withFetch({ "POST /v1/token/refresh": { body: { code: 401, message: "Invalid token" } } }, async () => {
    await assert.rejects(p.auth.refresh(live), (e) => e.signIn === "expired")
  })

  // The same refusal inside a wrapper: `{code:200, data:{code:401,…}}` passed
  // the top-level gate and then had no token, which was reported as "the
  // answer had no token" — a failure the host retries forever. It is the
  // expired sign-in it says it is.
  await withFetch({ "POST /v1/token/refresh": { body: { code: 200, data: { code: 401, message: "Token has expired" } } } }, async () => {
    await assert.rejects(p.auth.refresh(live), (e) => e.signIn === "expired")
  })
  await withFetch({ "POST /v1/token/refresh": { body: { code: 200, data: { code: "invalid_token", message: "Invalid token" } } } }, async () => {
    await assert.rejects(p.auth.refresh(live), (e) => e.signIn === "expired" && e.code === "invalid_token")
  })
  // but a wrapped refusal that is not about the sign-in stays a plain failure
  await withFetch({ "POST /v1/token/refresh": { body: { code: 200, data: { code: 500, message: "系统繁忙" } } } }, async () => {
    await assert.rejects(p.auth.refresh(live), (e) => e.signIn !== "expired" && /系统繁忙/.test(e.message))
  })

  // a token past its exp is never sent: the vendor would only refuse it
  const old = mkToken({ username: "user_1", exp: Math.floor(Date.now() / 1000) - 10 })
  await withFetch({}, async (calls) => {
    await assert.rejects(p.auth.refresh({ type: "oauth", access: old, refresh: old, expires: expiresAt(old) }), (e) => e.signIn === "expired")
    assert.equal(calls.length, 0, "an expired token must not reach the vendor")
  })
})

test("an oauth sign-in is the key the loader sends", async () => {
  const p = await CodarPlugin()
  const opts = await p.auth.loader(async () => ({ type: "oauth", access: TOKEN, refresh: "other", expires: expiresAt(TOKEN) }))
  assert.equal(opts.apiKey, TOKEN, "the host does not fall back to `key` for an oauth sign-in, so the loader must answer")
})

// The SMS sign-in: the vendor will not send a code without a solved captcha,
// so the plugin serves a page on 127.0.0.1 and makes every vendor call
// itself. These tests drive that page the way a browser would — the same
// URLs, the same bodies — with the vendor stubbed.
test("an expiry deeper than a plain refusal is the answer that reaches the card", async () => {
  // The first refusing node used to end the read: `{code:200, success:false,
  // data:{code:401,…}}` returned the outer flag, so the card said the points
  // read failed instead of marking the account expired — and the sign-in,
  // renewal and IP check lost the same fact. A deeper node that names a dead
  // sign-in (or a restriction) is the one whose words and fix the caller
  // needs.
  const { pointsOf, refusalWithin } = testables
  const p = await CodarPlugin()
  const u = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, success: false, data: { code: 401, message: "Invalid token", token: 0, agent_token: 0 } } },
      "/v1/agent/balance": { body: { data: { agent_balance: 7 } } },
      "/v1/daily-sign/status": { body: { code: 200, data: { isSigned: true } } },
      "/api/codar/activities/mine": { body: { code: 200, data: [] } },
    },
    async () => p.auth.usage(auth),
  )
  assert.equal(u.signIn, "expired", `a deep expiry is the sign-in's: ${JSON.stringify(u)}`)
  assert.deepEqual(refusalWithin({ success: false, data: { code: 401 } }), { code: 401 })
  await withFetch({ "/v1/gettoken": { body: { code: 200, success: false, data: { code: 401 } } } }, async () => {
    await assert.rejects(pointsOf(TOKEN, "user_1", {}), (e) => e.status === 401, "the read throws the expiry with its status")
  })
})

test("a refusal in the fourth wrapper is read, not walked past", async () => {
  // refusalWithin and unwrapped stopped at the same three hops, so a body
  // whose refusal sat one hop past the fields they read was accepted with its
  // token. Real bodies nest once; the loop bound is a loop guard, not a
  // promise about where the refusal may be.
  const { login, unwrapped } = testables
  const deep = { code: 200, data: { code: 200, data: { code: 200, data: { code: 200, token: TOKEN, username: "user_1", data: { code: 401, message: "Invalid token" } } } } }
  await withFetch({ "POST /v1/login": { body: deep } }, async () => {
    await assert.rejects(login("user_1", "pw"), (e) => e.code === "401", "the fourth-wrapper refusal is the refusal")
  })
  assert.equal(unwrapped(deep).code, 401, "and unwrapped reaches the same node")
})

test("a status answer's own already_claimed word still draws the row", async () => {
  // The status row's refusal walk read errorCodeOf, which reads `data.code`:
  // the day's own `already_claimed` under data was a refusal to that walk,
  // and the one row the person watches disappeared.
  const p = await CodarPlugin()
  const u = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 10, agent_token: 0 } },
      "/v1/agent/balance": { body: { data: { agent_balance: 0 } } },
      "/v1/daily-sign/status": { body: { code: 200, data: { code: "already_claimed", isSigned: true, retry_after: 3600 } } },
      "/api/codar/activities/mine": { body: { code: 200, data: [] } },
    },
    async () => p.auth.usage(auth),
  )
  const row = u.windows.find((w) => w.name === "每日签到")
  assert.ok(row, "the check-in row is drawn")
  assert.match(row.display, /今天已领/)
  assert.ok(row.resetsAt > Date.now(), "with the wait the answer stated")
})

test("a deep no-code already-claimed sentence is not overridden by an outer success word", async () => {
  // {code:200, message:"success", data:{data:{message:"Already signed
  // today", retry_after}}} was read off the outer generic word and recorded
  // as this attempt's claim: credit 0, and magpie's day settled on a claim
  // that never landed.
  const p = await CodarPlugin()
  const until = Math.floor(Date.now() / 1000) + 3600
  const u = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 10, agent_token: 0 } },
      "/v1/daily-sign": { body: { code: 200, message: "success", data: { data: { message: "Already signed today", retry_after: 3600 } } } },
      "/v1/daily-sign/status": { body: { code: 200, data: { isSigned: true, retry_after: 3600 } } },
      "/api/codar/activities/mine": { body: { code: 200, data: [] } },
    },
    async () => p.auth.checkin(auth),
  )
  assert.equal(u.outcome, "done", `the day's own statement wins: ${JSON.stringify(u)}`)
  assert.match(u.message, /今天已领/)
  assert.ok(u.until > until - 60_000, "the deep wait is what the card shows")
})

test("the verify page's send button retries a captcha that never loaded", async () => {
  // The verify page has no tab switch to ask again, and the send handler
  // returned on a missing captcha without asking for one: one failed ct4.js
  // left the security-check step with a button that did nothing.
  const { startSignIn } = await import("../lib/signinpage.mjs")
  const sms = await startSignIn({
    sendCode: async () => {},
    verifyCode: async () => ({ token: TOKEN, username: "user_1" }),
    verify: { hint: "h", phone: "" },
  })
  try {
    const html = await (await fetch(sms.url)).text()
    // The string that used to be asserted here was "if (!cap) { ensureCaptcha(); return }".
    // The block now also answers a click that arrives while the script is still
    // in flight, so the assertion names the behaviour: no widget means a new
    // ask, and an in-flight one is said out loud rather than swallowed.
    assert.match(html, /if \(!cap\) \{[\s\S]{0,700}?ensureCaptcha\(\)\s*return\s*\}/, "a click without a widget asks for it again")
    assert.match(html, /人机验证正在加载/, "and a click during the load is answered in words")
  } finally {
    sms.close()
  }
})

test("a refusal the page shows has what the page knows cut out of it", async () => {
  // The page's own cutting is the shape rules: they cannot see the phone
  // number it just sent or the code it just took, so a vendor sentence
  // quoting either back was shown as written (2026-11-27 review). The caller
  // that started the page knows those values, and hands the page a cleaner.
  // Note: index.mjs's sendCode already cuts the phone from the vendor's
  // sentence, so emptying clean's `known` array is not person-visible today —
  // the 2026-12-05 mutation probe that reported this as P1 was about defence
  // in depth, not a reachable leak.
  const { startSignIn } = await import("../lib/signinpage.mjs")
  const seen = []
  const page = await startSignIn({
    sendCode: async () => {
      throw new Error("13800138000 已被拒绝")
    },
    verifyCode: async () => ({ token: TOKEN, username: "user_1" }),
    clean: (said, body) => {
      seen.push([said, body?.phone])
      const phone = typeof body?.phone === "string" ? body.phone : ""
      return phone ? String(said).split(phone).join("…") : String(said)
    },
  })
  try {
    const res = await pageFetch(`${page.url}send`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ phone: "13800138000", captcha: { lot_number: "a", captcha_output: "b", pass_token: "c", gen_time: "d" } }),
    })
    const said = await res.json()
    assert.equal(seen[0]?.[1], "13800138000", "the cleaner was not given what the page sent")
    assert.equal(/13800138000/.test(said.error), false, `the number reached the page: ${said.error}`)
    assert.match(said.error, /已被拒绝/)
  } finally {
    page.close()
  }
})

test("an oversized body is answered with 413, and the listener still takes the next request", async () => {
  // readJson destroyed the request the moment the body crossed MAX_BODY. The
  // client saw ECONNRESET, no status and no sentence, because a reset killed
  // the response before the listener could write it (measured 2026-12-19: a
  // 20 KB POST to /send answered {"error":"ECONNRESET"} and no body).
  const { startSignIn } = await import("../lib/signinpage.mjs")
  const page = await startSignIn({
    sendCode: async () => {},
    verifyCode: async () => ({ token: TOKEN, username: "user_1" }),
  })
  try {
    const big = JSON.stringify({ phone: "1".repeat(20 * 1024) })
    const res = await pageFetch(`${page.url}send`, { method: "POST", headers: { "Content-Type": "application/json" }, body: big })
    assert.equal(res.status, 413, `the oversized body was reset instead of answered: ${res.status}`)
    assert.match((await res.json()).error, /请求内容过大/, "and says what happened")
    const after = await pageFetch(`${page.url}send`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ phone: "bad" }) })
    assert.equal(after.status, 400, "the listener still answers the next request")
    assert.match((await after.json()).error, /手机号/, "and the next request was read, not swallowed")
  } finally {
    page.close()
  }
})

test("a request body that never arrives is answered, not held open", async () => {
  // readJson had no bound: a client that sent its headers and stopped left the
  // promise pending until the runtime's own five-minute request timeout, with
  // one socket and one handler per connection and nothing saying why (measured
  // 2026-12-16: a POST naming Content-Length and sending half the body answered
  // nothing for as long as it was watched). The budget is the page's own.
  const { connect } = await import("node:net")
  const { startSignIn } = await import("../lib/signinpage.mjs")
  const page = await startSignIn({
    sendCode: async () => {},
    verifyCode: async () => ({ token: TOKEN, username: "user_1" }),
    qrcode: async () => ({ scene: "s-1", qrUrl: "https://codar-web.speedai.com/qr.png" }),
    status: async () => ({ state: "waiting" }),
    bodyMs: 300,
  })
  const u = new URL(page.url)
  try {
    const said = await new Promise((resolve, reject) => {
      const sock = connect(Number(u.port), "127.0.0.1", () => {
        sock.write(`POST ${u.pathname}verify HTTP/1.1\r\nHost: ${u.host}\r\nContent-Type: application/json\r\nContent-Length: 100\r\nOrigin: http://${u.host}\r\n\r\n{"phone":`)
      })
      let got = ""
      const timer = setTimeout(() => {
        sock.destroy()
        resolve(null)
      }, 4000)
      sock.on("data", (d) => {
        got += d.toString()
        if (!got.includes("\r\n\r\n") || got.length < 60) return
        clearTimeout(timer)
        sock.destroy()
        resolve(got)
      })
      sock.on("error", reject)
    })
    assert.ok(said, "the half-sent body was held open past its budget")
    assert.match(said, /^HTTP\/1\.1 408 /, `the answer was: ${String(said).slice(0, 40)}`)
    assert.match(said, /请求内容没有读完/, "and says what happened")
    // the listener is not wedged by the abandoned request
    const after = await pageFetch(`${page.url}qr`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })
    assert.equal(after.status, 200, "a later request still answers")
  } finally {
    page.close()
  }
})

test("a success with no token behind it is refused, not painted", async () => {
  // The page reported success on the HTTP status alone, so a vendor answer that
  // carried no token reached 登录成功 while wait() answered null and the host
  // said the sign-in was cancelled (2026-12-13 review). A sign-in this page
  // cannot hand over is not one it may call done.
  const { startSignIn } = await import("../lib/signinpage.mjs")
  const phone = { phone: "13800138000", code: "123456" }
  const verify = await startSignIn({
    sendCode: async () => {},
    verifyCode: async () => ({}),
    qrcode: async () => ({ scene: "s-1", qrUrl: "https://codar-web.speedai.com/qr.png" }),
    status: async () => ({ state: "waiting" }),
  })
  try {
    const res = await pageFetch(`${verify.url}verify`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(phone) })
    const said = await res.json()
    assert.equal(res.status, 400, `a tokenless verify answered ${res.status}: ${JSON.stringify(said)}`)
    assert.match(String(said.error), /没有返回令牌/, "and says what is missing")
    assert.equal(verify.state?.stage === "done", false, "the page is not on its success screen")
    // and wait() is still open: waking it here answered the host "cancelled",
    // which closed a page whose own reply said 请重试 (2026-12-20 review)
    const woke = await Promise.race([
      verify.wait(new AbortController().signal).then(() => "settled"),
      new Promise((r) => setTimeout(() => r("pending"), 80)),
    ])
    assert.equal(woke, "pending", "a tokenless verify left wait() for the next try")
  } finally {
    verify.close()
  }
  const poll = await startSignIn({
    sendCode: async () => {},
    verifyCode: async () => ({ token: TOKEN, username: "user_1" }),
    qrcode: async () => ({ scene: "s-2", qrUrl: "https://codar-web.speedai.com/qr.png" }),
    status: async () => ({ state: "done", token: "" }),
  })
  try {
    const res = await pageFetch(`${poll.url}status`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ scene: "s-2" }) })
    const said = await res.json()
    assert.equal(said.state, "error", `a tokenless done answered ${JSON.stringify(said)}`)
    const answer = await Promise.race([poll.wait(), new Promise((r) => setTimeout(() => r("pending"), 800))])
    assert.equal(/没有返回令牌/.test(String(answer?.error)), true, `the host was told: ${JSON.stringify(answer)}`)
  } finally {
    poll.close()
  }
})

test("a spent attempt budget ends the sign-in only where no other road is left", async () => {
  // The sentence used to say 请重新打开登录页, and reloading bought nothing: the
  // counters live in the listener's closure, so the page was served again and
  // the next correct code was refused — and nothing settled, so magpie sat on
  // the block for the whole TTL (2026-12-13 review).
  //
  // The other half, measured 2026-12-15: in the two-tab page a spent SMS budget
  // still has the QR side, and settling there ended the sign-in under a code
  // that still worked (/qr answered 200 after wait() had failed).
  const { startSignIn } = await import("../lib/signinpage.mjs")
  const wrong = async () => {
    throw Object.assign(new Error("验证码错误"), { reply: 400 })
  }
  const body = JSON.stringify({ phone: "13800138000", code: "000000" })
  const ask = async (page, route, b) => {
    const res = await pageFetch(`${page.url}${route}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: b })
    return { status: res.status, said: await res.json() }
  }

  // the verify page: no QR, so the budget is the last road and it settles
  const verify = await startSignIn({ verify: { sendCode: async () => {}, verifyCode: wrong, phone: "13800138000" }, maxSubmits: 1 })
  try {
    await ask(verify, "verify", body)
    const spent = await ask(verify, "verify", body)
    assert.equal(spent.status, 429, "the budget is what ran out")
    assert.equal(/重新打开登录页/.test(String(spent.said.error)), false, "the page does not name a reload that cannot help")
    assert.match(String(spent.said.error), /回到 magpie 重新发起登录/, "it names the road that works")
    const answer = await Promise.race([verify.wait(), new Promise((r) => setTimeout(() => r("pending"), 800))])
    assert.equal(/次数过多/.test(String(answer?.error)), true, `the host was told: ${JSON.stringify(answer)}`)
  } finally {
    verify.close()
  }

  // the two-tab page: the QR side is still a way in, so the host is not told
  const tabs = await startSignIn({
    sendCode: async () => {},
    verifyCode: wrong,
    qrcode: async () => ({ scene: "s-1", qrUrl: "https://codar-web.speedai.com/qr.png" }),
    status: async () => ({ state: "waiting" }),
    maxSubmits: 1,
  })
  try {
    await ask(tabs, "verify", body)
    const spent = await ask(tabs, "verify", body)
    assert.equal(spent.status, 429, "the SMS budget is spent here too")
    const drawn = await ask(tabs, "qr", JSON.stringify({}))
    assert.equal(drawn.status, 200, `the QR side still works: ${JSON.stringify(drawn)}`)
    const answer = await Promise.race([tabs.wait(), new Promise((r) => setTimeout(() => r("pending"), 500))])
    assert.equal(answer, "pending", `the sign-in was ended under a code that still works: ${JSON.stringify(answer)}`)
  } finally {
    tabs.close()
  }
})

test("a vendor sentence carrying a credential is cut before the page sees it", async () => {
  // know() only scrubbed the values the person had typed, so on the QR path —
  // where nothing has been typed yet — it was the identity, and a vendor
  // sentence quoting the token reached the page whole, into a DOM that runs the
  // vendor's own captcha script (2026-12-13 review). The shape pass now runs
  // whatever was remembered.
  const { startSignIn } = await import("../lib/signinpage.mjs")
  const jwt = "eyJhbGciOiJIUzI1NiJ9." + Buffer.from(JSON.stringify({ username: "user_1" })).toString("base64url") + "." + "x".repeat(32)
  const page = await startSignIn({
    qrcode: async () => {
      throw new Error(`生成失败 token=${jwt} Bearer ${jwt}`)
    },
    status: async () => ({ state: "waiting" }),
    sendCode: async () => {},
    verifyCode: async () => ({ token: TOKEN, username: "user_1" }),
    // Wired as index.mjs wires it: it cuts what the page already knows (the
    // phone and the code), and no shape pass — that pass is know()'s job, and
    // the case under test is the QR path where nothing has been typed yet.
    clean: (said, body) => {
      let out = String(said ?? "")
      for (const v of [body?.phone, body?.code]) if (typeof v === "string" && v) out = testables.scrubLine(out, v)
      return testables.cut(out, 400)
    },
  })
  try {
    const said = await (await pageFetch(`${page.url}qr`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).json()
    assert.ok(said.error, "the failure is still reported")
    assert.equal(/eyJ/.test(JSON.stringify(said)), false, `a credential reached the page: ${JSON.stringify(said).slice(0, 120)}`)
    assert.equal(/eyJ/.test(String(page.state?.error ?? "")), false, "nor into the state the page paints")
  } finally {
    page.close()
  }
})

test("a captcha that failed to load can be asked for again from the tab", async () => {
  // The page script sets capReady before the async load and never put it
  // back, so one failed ct4.js left the SMS tab with a disabled button and
  // no way to retry but closing the page. The code now resets the flag and
  // re-enables the button; this pins that the script does (the browser
  // behaviour is read off the page's own source, not run).
  const { startSignIn } = await import("../lib/signinpage.mjs")
  const sms = await startSignIn({ sendCode: async () => {}, verifyCode: async () => ({ token: TOKEN, username: "user_1" }) })
  try {
    const html = await (await fetch(sms.url)).text()
    assert.match(html, /catch \(e\) \{[\s\S]{0,300}?capReady = false/, "a failed captcha load puts the flag back")
    assert.match(html, /请重试/, "and says the person can retry")
    assert.match(html, /catch \(e\) \{[\s\S]{0,400}?el\("send"\)\.disabled = false/, "the button is not left disabled")
  } finally {
    sms.close()
  }
})

test("the end screen's halo glows behind the mark, and its still frame is its end state", async () => {
  // The halo is an ::after over the mark: positioned pseudo-elements paint
  // above in-flow content, so it sat over the white tick, and with
  // animations off it rested at opacity 1 / scale 1 — heavier than the
  // animation's own end frame. It is pushed behind the mark (z-index -1
  // inside the block's own stacking context) and its base carries the end
  // state, so reduced motion shows the finished glow, not a stronger one.
  const { startSignIn } = await import("../lib/signinpage.mjs")
  const page = await startSignIn({ sendCode: async () => {}, verifyCode: async () => ({ token: TOKEN, username: "user_1" }) })
  try {
    const html = await (await fetch(page.url)).text()
    const after = /\.end \.mark::after \{([^}]*)\}/.exec(html)?.[1] ?? ""
    assert.match(after, /z-index: -1/, "the halo paints behind the mark, not over the tick")
    assert.match(after, /opacity: \.7/, "its still frame is the end opacity")
    assert.match(after, /transform: scale\(1\.05\)/, "and the end scale")
    assert.match(html, /\.end \{[^}]*isolation: isolate/, "the centred block owns its stacking context, or the -1 layer falls behind the card")
    const halo = /@keyframes halo \{(.*)\}/.exec(html)?.[1] ?? ""
    assert.match(halo, /to \{ transform: scale\(1\.05\); opacity: \.7 \}/, "the keyframe ends where the base sits")
  } finally {
    page.close()
  }
})

test("the SMS page sends a code only with a solved captcha, then trades the code for a token", async () => {
  const { startSignIn } = await import("../lib/signinpage.mjs")
  const sent = []
  const sms = await startSignIn({
    sendCode: async (phone, captcha) => { sent.push({ phone, captcha }) },
    verifyCode: async (phone, code) => {
      assert.equal(phone, "13800138000")
      assert.equal(code, "123456")
      return { token: TOKEN, username: "user_1" }
    },
  })
  try {
    assert.match(sms.url, /^http:\/\/127\.0\.0\.1:\d+\/s\/[0-9a-f]{32}\/$/, "the page is loopback-only, behind a random path")

    // the page itself, and nothing outside its path
    const page = await fetch(sms.url)
    assert.equal(page.status, 200)
    assert.match(await page.text(), /ct4\.js/, "the page loads the vendor's own captcha bootstrap")
    assert.equal((await fetch(sms.url.replace(/\/s\/[0-9a-f]{32}\//, "/s/deadbeef/"))).status, 404, "another path token is not the page")

    // a send without the captcha fields is refused here, never asked of the vendor
    const bare = await pageFetch(`${sms.url}send`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ phone: "13800138000" }) })
    assert.equal(bare.status, 400)
    assert.equal(sent.length, 0, "an unsolved captcha must not reach the vendor")

    // a bad phone is refused too
    const bad = await pageFetch(`${sms.url}send`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ phone: "123", captcha: { lot_number: "a", captcha_output: "b", pass_token: "c", gen_time: "d" } }) })
    assert.equal(bad.status, 400)
    assert.equal(sent.length, 0)

    const ok = await pageFetch(`${sms.url}send`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ phone: "13800138000", captcha: { lot_number: "lot", captcha_output: "out", pass_token: "pass", gen_time: "123" } }),
    })
    assert.equal(ok.status, 200)
    assert.deepEqual(sent[0], { phone: "13800138000", captcha: { lot_number: "lot", captcha_output: "out", pass_token: "pass", gen_time: "123" } })

    // the code: a wrong shape is refused, the right one answers the token
    const wrong = await pageFetch(`${sms.url}verify`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ phone: "13800138000", code: "x" }) })
    assert.equal(wrong.status, 400)
    const signed = await pageFetch(`${sms.url}verify`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ phone: "13800138000", code: "123456" }) })
    assert.equal(signed.status, 200)
    const got = await sms.wait()
    assert.equal(got.token, TOKEN, "the page never sees the token; the caller does")
    assert.equal(got.username, "user_1")
  } finally {
    sms.close()
  }
})

test("the config read refuses a FIFO and a socket without waiting, and still reads a file", { skip: process.platform === "win32", timeout: 30000 }, async () => {
  // This hook runs in the one host process every plugin shares, so anything
  // that can block the read blocks magpie. A FIFO is the shape that used to
  // hang it; a socket answers open() with a platform errno instead of bytes
  // (macOS reports -102), which is the same "not a regular file" answer.
  const { readConfigText } = testables
  const dir = mkdtempSync(join(tmpdir(), "codar-cfg-"))
  const file = join(dir, "config.json")
  writeFileSync(file, '{"provider":{"speedai":{"token":"x"}}}')
  try {
    assert.match(readConfigText(file), /"token":"x"/, "a regular file still reads")

    const fifo = join(dir, "fifo")
    execFile("mkfifo", [fifo])
    const started = Date.now()
    assert.throws(() => readConfigText(fifo), (e) => e.code === "EFTYPE", "a FIFO was not refused")
    assert.ok(Date.now() - started < 2000, "the FIFO read waited instead of answering")

    const sock = join(dir, "sock")
    const server = createServer()
    await new Promise((r, rej) => { server.once("error", rej); server.listen(sock, r) })
    try {
      assert.throws(() => readConfigText(sock), (e) => e.code === "EFTYPE", "a socket was not refused")
    } finally {
      await new Promise((r) => server.close(r))
    }

    assert.throws(() => readConfigText(join(dir, "nope")), (e) => e.code === "ENOENT", "a missing file is still missing")
    assert.throws(() => readConfigText(dir), (e) => e.code === "EFTYPE", "a directory is still not a file")
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("a refusal in error.code or detail.code is a refusal, not a sign-in", async () => {
  // A gateway that answers `{code:200, error:{code:401}, data:{token}}` is
  // refusing the sign-in; reading only the envelope's own `code` handed the
  // token to the caller and finished a login that never happened
  // (2026-11-26 review). The same walk is what a QR status and a check-in read.
  const { refusalWithin, wechatStatusOf, restrictedWithin } = testables
  const refused = refusalWithin({ code: 200, error: { code: 401 }, data: { token: TOKEN, username: "user_1" } })
  assert.ok(refused, "an error.code 401 beside the token was read as no refusal")
  assert.equal(refusalWithin({ code: 200, detail: { code: 403 }, data: { token: TOKEN } })?.detail?.code, 403, "and so is detail.code")
  assert.equal(refusalWithin({ code: 200, data: { token: TOKEN, username: "user_1" } }), null, "a healthy answer is still no refusal")

  // the QR status reads the same fields for its 404
  for (const body of [
    { code: 200, error: { code: 404 }, data: { status: "SUCCESS", token: TOKEN } },
    { code: 200, detail: { code: 404 }, data: { status: "SUCCESS", token: TOKEN } },
  ]) {
    assert.equal(wechatStatusOf(body).state, "expired", `404 beside SUCCESS was not read as expired: ${JSON.stringify(body)}`)
  }

  // …and the sentence itself. Every gate above reads codes and flags; this endpoint also
  // speaks, and a body writing 「登录失败」 beside its own SUCCESS used to finish the page and save
  // the token — a credential the vendor had just disowned, written to plugin-auth.json. The
  // 2026-12-20 review blocked the stale *code* beside a SUCCESS; the stale *sentence* stayed
  // unread until a lane read the road again (2026-12-31 review).
  for (const field of ["message", "msg"]) {
    const body = { code: 200, [field]: "登录失败", data: { status: "SUCCESS", token: TOKEN } }
    const r = wechatStatusOf(body)
    assert.equal(r.state, "error", `a ${field} refusal beside SUCCESS finished the sign-in: ${JSON.stringify(r)}`)
    assert.match(r.message, /登录失败/, "and it keeps the vendor's own sentence")
  }
  // a deep sentence too: the poll puts its words under `data`
  const deep = wechatStatusOf({ code: 200, message: "查询成功", data: { status: "SUCCESS", token: TOKEN, msg: "该二维码已失效" } })
  assert.equal(deep.state, "error", "a refusal one wrapper down is still not a sign-in")
  // and a healthy sentence keeps its done
  assert.equal(
    wechatStatusOf({ code: 200, message: "查询成功", data: { status: "SUCCESS", token: TOKEN } }).state,
    "done",
    "a success sentence still signs in",
  )

  // and a restriction named in detail outranks the business word at the same node
  assert.equal(restrictedWithin({ code: "already_claimed", detail: { code: "account_restricted" } }), true, "a restriction beside already_claimed was read as the day claimed")
  assert.equal(restrictedWithin({ code: 200, data: { code: "already_claimed" } }), false, "a plain claim is not a restriction")

  // a done "token" with no account name anywhere is not a done: every card
  // read after it would fail for a name the token cannot supply
  const nameless = "eyJhbGciOiJIUzI1NiJ9." + Buffer.from(JSON.stringify({ sub: "u", exp: 9999999999 })).toString("base64url") + ".sig"
  assert.equal(wechatStatusOf({ code: 200, data: { status: "SUCCESS", token: nameless } }).state, "error", "a token with no account name finished the page")

  // This endpoint states 200 on its own answers: measured 2026-12-13,
  // {"code":200,"message":"生成成功"} for the scene and {"code":200,"message":
  // "查询成功","data":{"status":"pending"}} for the poll. A stated code that is
  // not 200 is therefore no answer, whatever stale SUCCESS body rides beside
  // it — only the send endpoint states 0 as its success word, and the shared
  // walk refuses it for every other endpoint (2026-12-12 review; 2026-12-20
  // review).
  const signed = (code) => wechatStatusOf({ ...(code === undefined ? {} : { code }), data: { status: "SUCCESS", token: TOKEN } }).state
  assert.equal(signed(200), "done", "the vendor's own code is a sign-in")
  assert.equal(signed(undefined), "done", "and so is an answer that states none")
  for (const code of [0, null, false, [], 500, "0"]) assert.equal(signed(code), "error", `code ${JSON.stringify(code)} beside SUCCESS finished the page`)
  // The same rule one wrapper down: this endpoint's answers are 200 at every
  // level it has been measured at, and a 0 that only the top level refused let
  // {code:200, data:{code:0, status:"SUCCESS", token}} finish the page on the
  // token inside the refusal (2026-12-20 review).
  const wrapped = (code) => wechatStatusOf({ code: 200, data: { code, status: "SUCCESS", token: TOKEN } }).state
  assert.equal(wrapped(200), "done", "a 200 under data is still the vendor's own code")
  for (const code of [0, null, false, [], 500, "0"]) assert.equal(wrapped(code), "error", `code ${JSON.stringify(code)} under data finished the page`)
  assert.equal(wechatStatusOf({ code: 200, message: "查询成功", success: true, data: { status: "pending", token: null, username: null } }).state, "waiting", "the measured pending shape still waits")
})

test("the sign-in page refuses to be framed, re-based or navigated, and leaks no referrer", async () => {
  // The page's origin carries a 128-bit path token. The four directives sent
  // here depend on nothing the vendor's captcha loads — a policy over
  // script-src/connect-src would need a live widget to check against (README) —
  // and no-referrer keeps the token out of any request the page's script makes
  // off this origin.
  const { startSignIn } = await import("../lib/signinpage.mjs")
  const sms = await startSignIn({
    verify: { sendCode: async () => {}, verifyCode: async () => ({ token: TOKEN, username: "user_1" }), hint: "该账号当前网络需要短信安全验证", phone: "13800138000" },
    copy: { title: "科搭短信安全验证", button: "完成验证" },
  })
  try {
    const res = await fetch(sms.url)
    const csp = res.headers.get("content-security-policy") ?? ""
    for (const directive of ["frame-ancestors 'none'", "base-uri 'none'", "form-action 'none'", "object-src 'none'"]) {
      assert.ok(csp.includes(directive), `the page's CSP is missing ${directive}: ${csp}`)
    }
    assert.equal(csp.includes("script-src"), false, "a script-src was sent without checking it against the widget")
    assert.equal(csp.includes("connect-src"), false, "a connect-src was sent without checking it against the widget")
    assert.equal(res.headers.get("referrer-policy"), "no-referrer")
    assert.equal(res.headers.get("x-content-type-options"), "nosniff")
    assert.equal(res.headers.get("cache-control"), "no-store")
  } finally {
    sms.close()
  }
})

test("the page escapes what it is handed, so a copy or a phone cannot become markup", async () => {
  // Every string on this page reaches it from outside this module: the sign-in
  // copy (a caller's, and the vendor's own sentences land here too), the phone
  // the vendor echoed back, and the messages the page shows. `esc` is the one
  // function between them and the markup, and deleting it entirely left the
  // suite green (found by mutation, 2026-12-01).
  const { startSignIn } = await import("../lib/signinpage.mjs")
  const hostile = '<script>alert(1)</script>'
  // Every character esc is responsible for has to appear in the payload: `&`
  // was missing, so `/[&<>"']/` could drop it and this test stayed green
  // (found by mutation, 2026-12-02). An unescaped ampersand is how `&lt;`
  // written by a person becomes markup on the next round trip.
  const ampersand = "A&B &amp; &#39;"
  const sms = await startSignIn({
    verify: {
      sendCode: async () => {},
      verifyCode: async () => ({ token: TOKEN, username: "user_1" }),
      hint: `hint${hostile}${ampersand}`,
      phone: `"><img src=x onerror=alert(1)>`,
    },
    copy: { title: `title${hostile}`, button: `button${hostile}` },
  })
  try {
    const html = await (await fetch(sms.url)).text()
    // the raw markup must not appear anywhere the page draws a string
    assert.equal(html.includes(hostile), false, "a <script> from the caller reached the page unescaped")
    assert.equal(html.includes("<img src=x onerror=alert(1)>"), false, "the phone's markup reached an attribute unescaped")
    // and the escaped form is what is there, so the text still shows
    assert.ok(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"), "the title is shown, escaped")
    assert.ok(html.includes("&quot;&gt;&lt;img src=x onerror=alert(1)&gt;"), "the phone is shown, escaped")
    assert.ok(html.includes("A&amp;B &amp;amp; &amp;#39;"), "an ampersand is escaped, not left to become markup")
  } finally {
    sms.close()
  }
})

test("the listener holds its own resend cooldown, so a script on the path cannot spend SMS", async () => {
  // The page's 60-second countdown is client-side: anything that knows the
  // path can POST /send. The listener refuses a second send inside the
  // cooldown with 429 and the vendor's call is never made; once the cooldown
  // has passed the next send goes through.
  const { startSignIn } = await import("../lib/signinpage.mjs")
  const sent = []
  let clock = 1_000
  const sms = await startSignIn({
    sendCode: async (phone) => { sent.push(phone) },
    verifyCode: async () => ({ token: TOKEN, username: "user_1" }),
    now: () => clock,
  })
  const post = (rest, body) => pageFetch(`${sms.url}${rest}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
  const send = { phone: "13800138000", captcha: { lot_number: "lot", captcha_output: "out", pass_token: "pass", gen_time: "123" } }
  try {
    assert.equal((await post("send", send)).status, 200)
    const again = await post("send", send)
    assert.equal(again.status, 429, "a second send inside the cooldown is refused")
    assert.match((await again.json()).error, /秒后再发送验证码/)
    assert.equal(sent.length, 1, "the refused send never reached the vendor")
    clock += 60_000
    assert.equal((await post("send", send)).status, 200, "a send after the cooldown goes through")
    assert.equal(sent.length, 2)
  } finally {
    sms.close()
  }
})

test("the cooldown is taken before the vendor is asked, and given back when the vendor refuses", async () => {
  // The cooldown was read before an await and written after it, so every
  // concurrent /send passed the check, and a script holding the page's solved
  // captcha could send SMS as often as it liked. A send the vendor refuses
  // must not leave the person waiting out a cooldown for a code that never
  // went.
  const { startSignIn } = await import("../lib/signinpage.mjs")
  const sent = []
  let refuse = false
  const sms = await startSignIn({
    // A send that takes a moment: the check used to run before this await,
    // so every POST that arrived while the first was in flight passed it.
    sendCode: async (phone) => {
      sent.push(phone)
      await new Promise((r) => setTimeout(r, 50))
      if (refuse) throw new Error("验证码发送失败")
    },
    verifyCode: async () => ({ token: TOKEN, username: "user_1" }),
  })
  const post = (rest, body) => pageFetch(`${sms.url}${rest}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
  const send = { phone: "13800138000", captcha: { lot_number: "lot", captcha_output: "out", pass_token: "pass", gen_time: "123" } }
  try {
    const burst = await Promise.all([0, 1, 2, 3, 4].map(() => post("send", send)))
    assert.equal(burst.filter((r) => r.status === 200).length, 1, "one of five simultaneous sends went through")
    assert.equal(burst.filter((r) => r.status === 429).length, 4, "the other four were refused by the cooldown")
    assert.equal(sent.length, 1, "the vendor was asked once")
    // a refused send gives the cooldown back
    let freshRefuse = true
    const fresh = await startSignIn({
      sendCode: async (phone) => {
        sent.push(phone)
        if (freshRefuse) throw new Error("验证码发送失败")
      },
      verifyCode: async () => ({ token: TOKEN }),
    })
    try {
      const refusedAt = await pageFetch(`${fresh.url}send`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(send) })
      assert.equal(refusedAt.status, 400, "the vendor's refusal is the answer")
      freshRefuse = false
      const second = await pageFetch(`${fresh.url}send`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(send) })
      assert.equal(second.status, 200, "a refused send does not hold the cooldown")
    } finally {
      fresh.close()
    }
  } finally {
    sms.close()
  }
})

test("a page stops trading codes after its budgets, refusals included", async () => {
  // A wrong code costs an attempt: five of them end the page's code trading
  // at the listener, before the vendor is asked again.
  const { startSignIn } = await import("../lib/signinpage.mjs")
  const asked = []
  const sms = await startSignIn({
    sendCode: async () => {},
    verifyCode: async (phone, code) => { asked.push(code); if (code === "000000") throw new Error("验证码错误"); return { token: TOKEN, username: "user_1" } },
    maxSubmits: 3,
  })
  const verify = (code) => pageFetch(`${sms.url}verify`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ phone: "13800138000", code }) })
  try {
    assert.equal((await verify("x")).status, 400, "a wrong shape still spends an attempt")
    assert.equal((await verify("000000")).status, 400)
    assert.equal((await verify("000000")).status, 400, "the third attempt reaches the vendor")
    assert.equal(asked.length, 2, "the two well-shaped codes were asked; the malformed one was not")
    const spent = await verify("123456")
    assert.equal(spent.status, 429, "the budget is spent before the correct code could be asked")
    assert.match((await spent.json()).error, /尝试次数过多/)
    assert.equal(asked.length, 2, "a spent page never reaches the vendor again")

    // The send route carries the same bound, and it needs its own: its cooldown is
    // given back when the vendor refuses, so the countdown never accumulates and a
    // page holding one solved captcha could replay /send as often as it liked —
    // measured 2026-12-31 at 100 POSTs, 100 vendor sends, no 429 ever. A refused
    // send spends an attempt, because what it proved is that the captcha works.
    const sent = []
    const again = await startSignIn({
      sendCode: async () => { sent.push(1); throw new Error("验证码发送失败") },
      verifyCode: async () => ({ token: TOKEN }),
      maxSends: 3,
    })
    const send = { phone: "13800138000", captcha: { lot_number: "lot", captcha_output: "out", pass_token: "pass", gen_time: "now" } }
    const ask = () => pageFetch(`${again.url}send`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(send) })
    try {
      const out = []
      for (let i = 0; i < 5; i += 1) out.push((await ask()).status)
      assert.deepEqual(out, [400, 400, 400, 429, 429], "three refusals spend the budget, the fourth never leaves")
      assert.equal(sent.length, 3, "the vendor was asked three times and no more")
      const said = await ask().then((r) => r.json())
      assert.match(String(said.error), /次数过多/, "and it says what to do about it")
    } finally {
      again.close()
    }
  } finally {
    sms.close()
  }
})

test("a vendor error sentence that quotes a credential does not reach the page", async () => {
  // The route handler put the thrown sentence on the page as it came: a vendor
  // 500 whose message quoted a token showed the token in the page and its JS,
  // against the module's own "the token never reaches the page at all". Every
  // route's failure answer is shape-scrubbed now.
  const { startSignIn } = await import("../lib/signinpage.mjs")
  const sms = await startSignIn({
    sendCode: async () => {},
    verifyCode: async () => { throw new Error(`系统错误 token=${TOKEN}`) },
  })
  try {
    const res = await pageFetch(`${sms.url}verify`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ phone: "13800138000", code: "123456" }) })
    const text = await res.text()
    assert.equal(res.status, 400)
    assert.ok(!text.includes(TOKEN), `the page is not shown the token: ${text}`)
    assert.match(text, /系统错误/, "the sentence itself is kept")
  } finally {
    sms.close()
  }
})

test("the page module is lib/signinpage.mjs and the plugin imports it from there", async () => {
  // The page's module moved into lib/ with the rest of the runtime. The
  // plugin's own import is what matters: a path left behind would fail at
  // load, and this pins the two together.
  const { startSignIn, DEFAULT_CAPTCHA_ID } = await import("../lib/signinpage.mjs")
  assert.equal(typeof startSignIn, "function")
  assert.match(DEFAULT_CAPTCHA_ID, /^[0-9a-f]{32}$/)
  const p = await CodarPlugin()
  const page = p.auth.methods.find((x) => x.label === "科搭OAuth登录")
  assert.equal(typeof page.authorize, "function", "the method the page serves is loaded from lib/signinpage.mjs")
})

test("a malformed request target answers 400 instead of taking the process down", async () => {
  // The listener parsed req.url with the URL constructor outside any try: a
  // request line whose target the parser refuses (an absolute URL with a
  // broken authority) threw out of the async listener, and nothing handled
  // that rejection — Node and Bun both ended the whole process on it, which
  // any local process could trigger while the page was open.
  const { startSignIn } = await import("../lib/signinpage.mjs")
  const sms = await startSignIn({ sendCode: async () => {}, verifyCode: async () => ({ token: TOKEN, username: "user_1" }) })
  try {
    const port = new URL(sms.url).port
    const answer = await new Promise((resolve, reject) => {
      const socket = net.connect(Number(port), "127.0.0.1", () => {
        socket.write(`GET http://[ HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\n\r\n`)
      })
      let text = ""
      socket.on("data", (d) => (text += d))
      socket.on("end", () => resolve(text))
      socket.on("error", reject)
      // A listener that throws instead of answering leaves the socket open;
      // the test must end anyway and say what it got.
      socket.setTimeout(2000, () => {
        socket.destroy()
        resolve(text)
      })
    })
    assert.match(answer, /^HTTP\/1\.1 400/, "the malformed target is answered, not thrown")
    // The listener is still serving: the page itself loads afterwards.
    assert.match(await (await fetch(sms.url)).text(), /科搭/, "the page survives a malformed request")
  } finally {
    sms.close()
  }
})

test("the client gate is read from the vendor's own sentence, not only from the code word", async () => {
  // The gateway's answers are not required to carry `client_not_supported` in
  // a field the plugin reads: a rewritten body can say it only in the
  // sentence. Read as a claim that is a false check-in; read as an expiry it
  // is a sign-in prompt that cannot help.
  const p = await CodarPlugin()
  const sentence = "This login credential is restricted to Codar. Use an API key for other clients."
  const shapes = [
    { code: 200, message: sentence },
    { success: true, message: sentence },
    { code: 403, message: sentence },
  ]
  for (const [i, body] of shapes.entries()) {
    const r = await withFetch(
      { "/v1/gettoken": { body: { code: 200, token: 9, agent_token: 0 } }, "/v1/daily-sign": { body, status: i === 2 ? 403 : 200 } },
      async () => p.auth.checkin(auth),
    )
    assert.equal(r.outcome, "failed", `shape ${i}: the sentence is a refusal`)
    assert.match(r.message, /client_not_supported/, `shape ${i}: and says which refusal it was`)
    assert.doesNotMatch(r.message, /登录已过期/, `shape ${i}: not an expiry`)
  }
  const u = await withFetch(
    {
      "/v1/gettoken": { body: { detail: { message: sentence } }, status: 403 },
      "/v1/agent/balance": { body: { detail: { message: sentence } }, status: 403 },
      "/v1/daily-sign/status": { body: { code: 200, data: {} } },
      "/api/codar/activities/mine": { body: { code: 200, data: [] } },
    },
    async () => p.auth.usage(auth),
  )
  assert.match(u.error ?? "", /client_not_supported/)
  assert.equal(u.signIn, "", "the sentence alone still must not mark the account signed out")
})

test("a gate under `data`, or spelled in another case, is still the gate", async () => {
  // The gateway's rewrite is not required to put the refusal on the envelope:
  // a success word outside and the gate inside is still a gate (read as a
  // claim it settled a day that never landed), a numeric 403 beside the gate
  // sentence is the gate and not an expiry (re-login cannot fix it), and a
  // word code spelled in upper case is the same word.
  const p = await CodarPlugin()
  const sentence = "This login credential is restricted to Codar. Use an API key for other clients."
  const shapes = [
    { body: { code: 200, message: "签到成功", data: { code: 200, message: "client_not_supported" } }, status: 200 },
    { body: { code: 200, message: "签到成功", data: { code: 403, message: sentence } }, status: 200 },
    { body: { code: "CLIENT_NOT_SUPPORTED", message: "nope" }, status: 200 },
  ]
  for (const [i, { body, status }] of shapes.entries()) {
    const r = await withFetch(
      { "/v1/gettoken": { body: { code: 200, token: 9, agent_token: 0 } }, "/v1/daily-sign": { body, status } },
      async (calls) => {
        const out = await p.auth.checkin(auth)
        assert.ok(!calls.some((c) => String(c.url).includes("/api/codar/activities/free-model")), `shape ${i}: a gate claims no free model`)
        return out
      },
    )
    assert.equal(r.outcome, "failed", `shape ${i}: the gate is not a claim`)
    assert.match(r.message, /client_not_supported/, `shape ${i}: and says which refusal it was`)
    assert.doesNotMatch(r.message, /登录已过期|签到成功/, `shape ${i}: not an expiry, and not a claim`)
  }
  // Both refusals stated at once: the account restriction's word code keeps
  // its meaning (the fix is the vendor's support), on every hook — the two
  // balance readers already read it first.
  const both = { code: "account_restricted", message: sentence }
  for (const [i, status] of [200, 403].entries()) {
    const r = await withFetch(
      { "/v1/gettoken": { body: { code: 200, token: 9, agent_token: 0 } }, "/v1/daily-sign": { body: both, status } },
      async () => p.auth.checkin(auth),
    )
    assert.match(r.message, /account_restricted/, `shape ${i}: the restriction's own word`)
    assert.doesNotMatch(r.message, /client_not_supported/, `shape ${i}: not the client gate`)
  }
  const u2 = await withFetch(
    {
      "/v1/gettoken": { body: both, status: 403 },
      "/v1/daily-sign/status": { body: { code: 200, data: {} } },
      "/api/codar/activities/mine": { body: { code: 200, data: [] } },
    },
    async () => p.auth.usage(auth),
  )
  assert.match(u2.error ?? "", /account_restricted/, "the balance read keeps the same order")
  // The usage card reads the same answers: a gate one wrapper deeper than
  // `data`, on an HTTP 403 and on a 200 beside it, is the whole card's answer.
  const usageShapes = [
    { "/v1/agent/balance": { body: { code: 200, data: { code: 200, message: "ok", data: { message: sentence } } }, status: 403 } },
    { "/v1/agent/balance": { body: { code: 200, data: { code: 200, message: "ok", data: { message: sentence } } }, status: 200 } },
  ]
  for (const balance of usageShapes) {
    const u = await withFetch(
      {
        "/v1/gettoken": { body: { code: 200, token: 9, agent_token: 0 } },
        "/v1/daily-sign/status": { body: { code: 200, data: {} } },
        "/api/codar/activities/mine": { body: { code: 200, data: [] } },
        ...balance,
      },
      async () => p.auth.usage(auth),
    )
    assert.match(u.error ?? "", /client_not_supported/, `${balance["/v1/agent/balance"].status}: the nested sentence is the gate`)
    assert.equal(u.signIn, "", "the gate is not marked as an expired sign-in")
  }
})

test("a cancelled callback closes the page even when the authorize signal is live", async () => {
  // The host passes the callback its OWN signal (callback(undefined,
  // { signal })) and passes a different one to authorize. The plugin waited on
  // the authorize one, so a callback the host gave up on left the listener and
  // the vendor's poll running for the page's whole TTL (2026-11-27 review).
  const p = await CodarPlugin()
  const sms = p.auth.methods.find((x) => x.label === "科搭OAuth登录")
  const authCtl = new AbortController()
  const opened = await sms.authorize({}, { signal: authCtl.signal })
  assert.equal(authCtl.signal.aborted, false)
  const callCtl = new AbortController()
  const pending = opened.callback(undefined, { signal: callCtl.signal })
  const began = Date.now()
  callCtl.abort()
  // bounded: a cancel that only settles when the page's TTL runs out answers
  // "failed" too, and that is the bug this test is about
  const answered = await Promise.race([
    pending,
    new Promise((_, reject) => setTimeout(() => reject(new Error("the callback did not answer within 5 s of its cancellation")), 5000)),
  ])
  assert.ok(Date.now() - began < 5000, "a cancelled callback answers now, not at the TTL")
  assert.equal(answered.type, "failed", `a cancelled callback answered ${JSON.stringify(answered)}`)
  // the page is closed: its own URL no longer answers at all
  await assert.rejects(() => fetch(opened.url), "the listener outlived the callback's cancellation")
  authCtl.abort()
})

test("a QR answer that refused is not a scene the page can draw", async () => {
  // The vendor can say yes with a 200 and refuse in the body (a root business
  // code). The page drew from `scene`/`qr_url` that a refusal does not carry
  // and then polled a scene that never existed (2026-11-27 review).
  const p = await CodarPlugin()
  const sms = p.auth.methods.find((x) => x.label === "科搭OAuth登录")
  const ctl = new AbortController()
  const opened = await sms.authorize({}, { signal: ctl.signal })
  const real = globalThis.fetch
  testables.nativeFetch = null
  globalThis.fetch = async (url, init) => {
    const u = String(url instanceof Request ? url.url : url)
    if (u.startsWith("http://127.0.0.1")) return real(url, init)
    if (new URL(u).pathname === "/v1/wechat/login/qrcode") {
      return new Response(JSON.stringify({ code: 503, message: "服务暂时不可用" }), { status: 200, headers: { "Content-Type": "application/json" } })
    }
    return new Response(JSON.stringify({ detail: "Not Found" }), { status: 404 })
  }
  try {
    const got = await pageFetch(`${opened.url}qr`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })
    assert.notEqual(got.status, 200, "a refused QR answer was handed to the page as a scene")
    const said = await got.json()
    // the refusal reached the page as the vendor's own sentence, not through
    // the "answered yes, carried no code" fallback: the fallback prefixes its
    // text, so a run that dropped businessCodes would not match this
    assert.match(String(said.error ?? ""), /^服务暂时不可用/, `the refusal's own sentence: ${JSON.stringify(said)}`)
  } finally {
    globalThis.fetch = real
    ctl.abort()
  }
})

test("a code the vendor refused in the body is not a code it sent", async () => {
  // The vendor answers a refusal with 200 too: `{"success":false}` or a
  // business code, beside the same message. Read as "sent", the page started
  // its countdown over a code that never went out, and the person had no way
  // to try again inside the same minute (2026-11-27 review).
  const captcha = { lot_number: "l", captcha_output: "o", pass_token: "p", gen_time: "1" }
  const GATE = "client_not_supported"
  const LIMITED = "account_restricted"
  // Each body names the sentence it must reach the page with, not just "some
  // refusal": the middle of this regex once accepted either policy sentence for
  // either body, so swapping the two could not fail (2026-12-22 re-review).
  for (const [body, status, want] of [
    [{ code: 200, success: false, message: "发送过于频繁，请稍后再试" }, 200, "发送过于频繁"],
    [{ code: 200, data: { code: 400, message: "手机号格式不正确" } }, 200, "手机号格式不正确"],
    // Refusals wrapped in the other fields the vendor's clients use: read
    // only the two code fields, each of these answered {"ok":true} and the
    // page painted 验证码已发送 over a code that never went (2026-12-19 review).
    [{ code: 200, detail: { code: 429, message: "发送太频繁" } }, 200, "发送太频繁"],
    [{ code: 200, data: { error: { code: 400, message: "参数错误" } } }, 200, "参数错误"],
    [{ code: 200, data: {}, error: { code: "rate_limited", message: "限流" } }, 200, "限流"],
    [{ code: 200, error: { code: 400, message: "发送失败" } }, 200, "发送失败"],
    // The refusal spelled only in a sentence, beside the vendor's success word.
    // The send road read the two code fields and the envelope's `message`, so
    // a gate sitting in `detail.message` was a code on its way and the page
    // started its minute over nothing (2026-12-22 review). The gate's sentence
    // and the restriction's are different sentences and the restriction speaks
    // first.
    [{ code: 200, message: "发送成功", detail: { message: "This login credential is restricted to Codar. Use an API key for other clients." } }, 200, GATE],
    [{ code: 200, message: "发送成功", error: { message: "API access is restricted. Please contact support." } }, 200, LIMITED],
    // and the same body behind an HTTP status: the rejection road read the
    // envelope's message alone and handed the page the vendor's 发送成功
    // (2026-12-22 re-review)
    [{ code: 403, message: "发送成功", detail: { message: "This login credential is restricted to Codar. Use an API key for other clients." } }, 403, GATE],
    [{ code: 403, message: "发送成功", detail: { message: "API access is restricted. Please contact support." } }, 403, LIMITED],
    // a refusal with no sentence of its own and the vendor's send-success word
    // outside: the whole-answer walk picked 发送成功 as the reason nothing was
    // sent (2026-12-22 re-review)
    [{ code: 200, message: "验证码发送成功", data: { code: 500 } }, 200, "发送失败"],
    // and a refusal that merely carries the success word or 已发送 keeps its
    // own reason and wait advice, while a landing claim that also carries
    // retry advice is still a claim that a code went out (2026-12-22
    // re-review)
    [{ code: 200, message: "验证码发送不成功，请稍后再试" }, 200, "发送不成功"],
    [{ code: 200, message: "验证码已发送次数过多，请稍后再试", data: { code: 500 } }, 200, "次数过多"],
    [{ code: 200, message: "验证码已发送，如未收到请稍后重试", data: { code: 500 } }, 200, "发送失败"],
    [{ code: 200, message: "发送验证码成功", data: { code: 500 } }, 200, "发送失败"],
    // a landing claim whose trailing advice or qualifier carries a refusal
    // word, or an English claim a negation contradicts, is still judged by its
    // head clause (2026-12-22 re-review)
    [{ code: 200, message: "验证码已发送，10分钟内有效，过期无效", data: { code: 500 } }, 200, "发送失败"],
    [{ code: 200, message: "验证码已发送，今日剩余次数3次", data: { code: 500 } }, 200, "发送失败"],
    [{ code: 200, message: "The verification code was not sent", data: { code: 500 } }, 200, "not sent"],
    // a successful English sentence with "with no errors" is not a negation,
    // and a period or colon ends the head clause (2026-12-22 re-review)
    [{ code: 200, message: "The verification code was sent with no errors", data: { code: 500 } }, 200, "发送失败"],
    [{ code: 200, message: "The verification code was sent. Do not share it.", data: { code: 500 } }, 200, "发送失败"],
    [{ code: 200, message: "验证码已发送：过期无效", data: { code: 500 } }, 200, "发送失败"],
    // a shelf-life note exempts only the note: a cap stated *before* it stands, and the
    // veto used to drop the whole clause at the note's first match — 「今日次数已达上限
    // （过期不补）」 answered that the code went out (2026-12-26 re-review)
    [{ code: 0, message: "验证码已发送，今日次数已达上限（过期不补）" }, 200, "上限"],
    // read the other way, a note written as 过时 covers the clause the same way 过期 does:
    // it says when the code stops working, not that this send failed
  ]) {
    const p = await CodarPlugin()
    const sms = p.auth.methods.find((x) => x.label === "科搭OAuth登录")
    const ctl = new AbortController()
    const opened = await sms.authorize({}, { signal: ctl.signal })
    // the page's own URL is loopback: only the vendor calls are stubbed, and
    // they are stubbed after the page is open so the page's requests still go
    // to its own listener
    const real = globalThis.fetch
    testables.nativeFetch = null
    globalThis.fetch = async (url, init) => {
      const u = String(url instanceof Request ? url.url : url)
      if (u.startsWith("http://127.0.0.1")) return real(url, init)
      if (new URL(u).pathname === "/v1/verification-code") return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } })
      return new Response(JSON.stringify({ detail: "Not Found" }), { status: 404 })
    }
    try {
      const sent = await pageFetch(`${opened.url}send`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone: "13800138000", captcha }),
      })
      assert.equal(sent.status, 429, `a refused send answered ${sent.status}: ${JSON.stringify(body)}`)
      const shown = await sent.json()
      if (want === GATE) assert.match(String(shown.error ?? ""), /client_not_supported|科搭限制登录凭据/, `the gate's own sentence reaches the page: ${shown.error}`)
      else if (want === LIMITED) assert.match(String(shown.error ?? ""), /account_restricted|账号 API 访问受限/, `the restriction's own sentence reaches the page: ${shown.error}`)
      else assert.ok(String(shown.error ?? "").includes(want), `the vendor's own sentence reaches the page: ${shown.error}`)
      assert.equal(String(shown.error ?? "").includes("13800138000"), false, "the number the person typed is not echoed back")
    } finally {
      globalThis.fetch = real
      ctl.abort()
    }
  }
})

test("the send's one reader answers both roads the same way", async () => {
  // The 200 road and the HTTP-status road used to ask the same question twice:
  // the refusal walk read a landing claim's trailing qualifier as a refusal, so
  // 「验证码已发送，10分钟内有效，过期无效」 was reported to the person as a
  // send that failed, while the status road read only the envelope's message, so
  // an HTTP 500 whose body said 手机号格式不正确 under 发送成功 handed the page
  // 发送成功 (2026-12-23 review). One reader, one answer, both roads.
  const captcha = { lot_number: "l", captcha_output: "o", pass_token: "p", gen_time: "1" }
  for (const [body, status, want] of [
    [{ code: 0, message: "验证码已发送，10分钟内有效，过期无效" }, 200, "SENT"],
    [{ code: 0, message: "The verification code was sent. Do not share it." }, 200, "SENT"],
    [{ message: "发送成功", detail: { message: "手机号格式不正确" } }, 500, "手机号格式不正确"],
    [{ message: "The verification code was sent. Do not share it." }, 500, "发送失败"],
    [{ message: "发送过于频繁，请稍后再试" }, 500, "发送过于频繁"],
    // a tail that says the send itself failed is a second, harder answer than
    // the advice or expiry qualifiers the head rule ignores (2026-12-24
    // re-review: this read as sent and answered 200 before)
    [{ code: 0, message: "验证码已发送，发送失败" }, 200, "发送失败"],
    [{ message: "The verification code was sent. The send failed." }, 500, "failed"],
    [{ code: 0, message: "验证码已发送，如接收失败请稍后重试" }, 200, "SENT"],
    [{ code: 0, message: "验证码已发送，如发送失败请稍后重试" }, 200, "SENT"],
    [{ code: 0, message: "The verification code was sent. If the send failed, try again." }, 200, "SENT"],
    [{ code: 0, message: "验证码已发送，短信发送不成功请稍后重试" }, 200, "发送不成功"],
    // a denial in its own single clause: the head-clause rule has no tail to
    // look at, so it is the shared refusal list that has to know the negated
    // send verb and the missing target (2026-12-24 review)
    [{ code: 0, message: "验证码未发送" }, 200, "验证码未发送"],
    [{ code: 0, message: "没有发送短信" }, 200, "没有发送短信"],
    [{ code: 0, message: "The code was not sent" }, 200, "not sent"],
    [{ code: 0, message: "SMS was never sent" }, 200, "never sent"],
    [{ code: 0, message: "手机号不存在" }, 200, "手机号不存在"],
    [{ code: 0, message: "Invalid phone number" }, 200, "Invalid"],
    [{ code: 0, message: "若手机号欠费，验证码发送失败" }, 200, "验证码发送失败"],
    // the refusal words name their object, so an aside about some other thing
    // inside a claim is not a refusal of this send (2026-12-24 re-review: bare
    // 不存在 and `invalid` made the first two answer 429)
    [{ code: 0, message: "验证码已发送（本通道不存在延迟）" }, 200, "SENT"],
    [{ code: 0, message: "Code sent (invalid numbers are skipped)" }, 200, "SENT"],
    [{ code: 0, message: "验证码已发送，如手机号不存在请核对后重试" }, 200, "SENT"],
    [{ message: "如手机号格式不正确，请核对后重试" }, 500, "手机号格式不正确"],
  ]) {
    const p = await CodarPlugin()
    const sms = p.auth.methods.find((x) => x.label === "科搭OAuth登录")
    const ctl = new AbortController()
    const opened = await sms.authorize({}, { signal: ctl.signal })
    const real = globalThis.fetch
    testables.nativeFetch = null
    globalThis.fetch = async (url, init) => {
      const u = String(url instanceof Request ? url.url : url)
      if (u.startsWith("http://127.0.0.1")) return real(url, init)
      if (new URL(u).pathname === "/v1/verification-code") return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } })
      return new Response(JSON.stringify({ detail: "Not Found" }), { status: 404 })
    }
    try {
      const sent = await pageFetch(`${opened.url}send`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone: "13800138000", captcha }),
      })
      const shown = await sent.json()
      if (want === "SENT") {
        assert.equal(sent.status, 200, `a send that went out answered ${sent.status}: ${JSON.stringify(body)}`)
        assert.equal(shown.ok, true, `and the page is told it went out: ${JSON.stringify(shown)}`)
      } else {
        assert.equal(sent.status, 429, `a refused send answered ${sent.status}: ${JSON.stringify(body)}`)
        assert.ok(String(shown.error ?? "").includes(want), `the vendor's own sentence reaches the page: ${shown.error}`)
      }
      assert.equal(String(shown.error ?? "").includes("13800138000"), false, "the number the person typed is not echoed back")
    } finally {
      globalThis.fetch = real
      ctl.abort()
    }
  }
})

test("a QR answer that is a policy refusal says the policy sentence", async () => {
  // wechatQrOf refuses a 200 policy body, and the /qr handler then named the
  // answer malformed (二维码数据不完整) instead of the policy sentence the
  // same body gives on every other road (2026-12-22 re-review).
  const p = await CodarPlugin()
  const GATE = "This login credential is restricted to Codar. Use an API key for other clients."
  const sms = p.auth.methods.find((x) => x.label === "科搭OAuth登录")
  const ctl = new AbortController()
  const opened = await sms.authorize({}, { signal: ctl.signal })
  const real = globalThis.fetch
  testables.nativeFetch = null
  let qrAnswer = null
  globalThis.fetch = async (url, init) => {
    const u = String(url instanceof Request ? url.url : url)
    if (u.startsWith("http://127.0.0.1")) return real(url, init)
    if (new URL(u).pathname === "/v1/wechat/login/qrcode") return qrAnswer()
    return new Response(JSON.stringify({ detail: "Not Found" }), { status: 404 })
  }
  try {
    // the top code is 200 and the policy sentence hides in detail.message
    qrAnswer = () =>
      new Response(
        JSON.stringify({ code: 200, message: "生成成功", detail: { message: GATE }, data: { scene: "s1", qr_url: "https://codar-web.speedai.com/qr/s1.png" } }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      )
    let got = await pageFetch(`${opened.url}qr`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })
    assert.equal(got.status, 400, `a refused QR answer answered ${got.status}`)
    let said = await got.json()
    assert.match(String(said.error ?? ""), /client_not_supported|科搭限制登录凭据/, `the policy sentence reaches the page: ${said.error}`)
    // and request() throws on the HTTP status with the envelope's success word
    // as its message (2026-12-22 re-review)
    qrAnswer = () =>
      new Response(
        JSON.stringify({ message: "生成成功", detail: { code: "client_not_supported", message: GATE } }),
        { status: 403, headers: { "Content-Type": "application/json" } },
      )
    got = await pageFetch(`${opened.url}qr`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })
    assert.equal(got.status, 400, `a refused QR status answered ${got.status}`)
    said = await got.json()
    assert.match(String(said.error ?? ""), /client_not_supported|科搭限制登录凭据/, `not the envelope's success word: ${said.error}`)
  } finally {
    globalThis.fetch = real
    ctl.abort()
  }
})

test("this endpoint's own success word is 0 at any depth", async () => {
  // The /send request carried businessCodes: true, whose gate refuses every
  // code but 200 before sentOk sees the body: a top-level {code:0} — this
  // endpoint's stated success word, the one sentOk accepts — answered the page
  // a raw "code 0", while the same success one wrapper down
  // ({code:200, data:{code:0}}) was accepted (2026-12-19 review). sentOk is
  // the endpoint's single reader now, so both spellings agree.
  const captcha = { lot_number: "l", captcha_output: "o", pass_token: "p", gen_time: "1" }
  for (const body of [{ code: 0 }, { code: 200, data: { code: 0 } }, { code: 200 }, { code: 0, data: {} }]) {
    const p = await CodarPlugin()
    const sms = p.auth.methods.find((x) => x.label === "科搭OAuth登录")
    const ctl = new AbortController()
    const opened = await sms.authorize({}, { signal: ctl.signal })
    const real = globalThis.fetch
    testables.nativeFetch = null
    globalThis.fetch = async (url, init) => {
      const u = String(url instanceof Request ? url.url : url)
      if (u.startsWith("http://127.0.0.1")) return real(url, init)
      if (new URL(u).pathname === "/v1/verification-code") return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } })
      return new Response(JSON.stringify({ detail: "Not Found" }), { status: 404 })
    }
    try {
      const sent = await pageFetch(`${opened.url}send`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone: "13800138000", captcha }),
      })
      assert.equal(sent.status, 200, `a sent code answered ${sent.status}: ${JSON.stringify(body)}`)
      assert.equal((await sent.json()).ok, true, `and the page may start its countdown: ${JSON.stringify(body)}`)
    } finally {
      globalThis.fetch = real
      ctl.abort()
    }
  }
})

test("the send reads the vendor's sentence, and refuses alike whatever carried it", async () => {
  // The code is this endpoint's success word (0 or 200), so the words beside
  // it are the only thing that can say the code never went out: a body that
  // numbers itself 0 while stating its own refusal answered {"ok":true} and
  // the page painted 验证码已发送 over a code the vendor had not sent
  // (2026-12-19 review). The word code the check-in's reader exempts is the
  // check-in's day statement; this endpoint sends a code, so it refuses every
  // word code. And a refusal the vendor spoke with an HTTP status is the same
  // refusal, so the page answers 429 either way.
  const captcha = { lot_number: "l", captcha_output: "o", pass_token: "p", gen_time: "1" }
  const send = async (body, status = 200) => {
    const p = await CodarPlugin()
    const sms = p.auth.methods.find((x) => x.label === "科搭OAuth登录")
    const ctl = new AbortController()
    const opened = await sms.authorize({}, { signal: ctl.signal })
    const real = globalThis.fetch
    testables.nativeFetch = null
    globalThis.fetch = async (url, init) => {
      const u = String(url instanceof Request ? url.url : url)
      if (u.startsWith("http://127.0.0.1")) return real(url, init)
      if (new URL(u).pathname === "/v1/verification-code") return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } })
      return new Response(JSON.stringify({ detail: "Not Found" }), { status: 404 })
    }
    try {
      const sent = await pageFetch(`${opened.url}send`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone: "13800138000", captcha }),
      })
      return { status: sent.status, body: await sent.json() }
    } finally {
      globalThis.fetch = real
      ctl.abort()
    }
  }
  const rows429 = [
    ["a 0 that states a refusal", { code: 0, message: "发送过于频繁，请稍后再试" }, "频繁"],
    // the keep token must be one only the vendor's sentence carries: "发送失败" is also
    // the plugin's own fallback line, so the row read the same either way (2026-12-27 review)
    ["a 0 one wrapper down that states a refusal", { code: 200, data: { code: 0, message: "发送失败：运营商通道异常" } }, "运营商"],
    ["the check-in's own word code", { code: 200, error: { code: "already_claimed", message: "已领取" } }, "已领取"],
    // a tail that takes the head's claim back: the check-in's readers call 「限流阈值已触发」
    // a refusal, and a send road that read the same sentence as a sent code was a third
    // answer to one question (2026-12-25 review). 「系统维护中」 is the plain case.
    ["a sent claim with a fired limit behind it", { code: 0, message: "验证码已发送，限流阈值已触发" }, "限流"],
    ["a sent claim inside a maintenance window", { code: 0, message: "验证码已发送，系统维护中" }, "维护"],
    // the same sentence refused by the check-in's reader had no word on the send road:
    // the veto only knew 发送/短信/系统, so an invalid number, a dead gateway, an exhausted
    // quota or a frozen account answered 200 with a countdown the vendor never earned
    // (2026-12-26 review, thirteen bodies)
    ["a sent claim to a dead number", { code: 0, message: "验证码已发送，该号码无效" }, "无效"],
    ["a sent claim to an unknown number", { code: 0, message: "验证码已发送，手机号不存在" }, "不存在"],
    ["a sent claim from a dead gateway", { code: 0, message: "验证码已发送，Bad Gateway" }, "Gateway"],
    ["a sent claim over quota", { code: 0, message: "验证码已发送，quota exceeded" }, "quota"],
    ["a sent claim on a frozen account", { code: 0, message: "验证码已发送，账号被冻结" }, "冻结"],
    ["a sent claim on a blocked channel", { code: 0, message: "验证码已发送，通道被封禁" }, "封禁"],
    ["a sent claim with the daily cap hit", { code: 0, message: "验证码已发送，daily limit reached" }, "daily limit"],
    ["a sent claim on a congested channel", { code: 0, message: "验证码已发送，短信通道拥堵" }, "拥堵"],
    ["a sent claim under an operator cap", { code: 0, message: "验证码已发送，operator 限频" }, "限频"],
    ["a sent claim from an unavailable service", { code: 0, message: "验证码已发送，service unavailable" }, "unavailable"],
    ["a sent claim with the count capped", { code: 0, message: "验证码已发送，今日发送次数已达上限" }, "上限"],
    // a dead channel or a dead number is a refusal: 失效 is shelf life only when it names
    // an old code, and a note exempts only its own span (2026-12-27 re-review)
    ["a sent claim on a dead channel", { code: 0, message: "验证码已发送，通道已失效" }, "失效"],
    ["a sent claim on a dead number", { code: 0, message: "验证码已发送，号码已失效" }, "失效"],
    ["a sent claim with a note beside a frozen number", { code: 0, message: "验证码已发送，10分钟内有效且号码已被冻结" }, "冻结"],
    // the marker words (旧的/原来的/上一次) mark their own fragment, not every refusal that
    // follows them in the same clause (2026-12-27 re-review)
    ["an old code beside a frozen number", { code: 0, message: "验证码已发送，旧的 code 无效且号码已被冻结" }, "冻结"],
    ["an old code beside a capped day", { code: 0, message: "验证码已发送，旧的 code 无效且今日次数已达上限" }, "上限"],
    // joined by nothing at all: the marker note covers one refusal, not the next predicate
    ["an old code beside a frozen number, space-joined", { code: 0, message: "验证码已发送，旧的 code 无效 号码已被冻结" }, "冻结"],
    // the tail veto reads the tail from this clause onward: a lift in one comma segment and
    // the assertion of it in the next is the sentence the check-in calls a refusal
    ["a lifted state asserted by the next clause", { code: 0, message: "验证码已发送，限流已解除，阈值已触发" }, "阈值"],
    // a numbered clause keeps its own verb on the send road too (2026-12-28 re-review)
    ["a numbered clause after a sent claim", { code: 0, message: "验证码已发送，限流阈值1.已触发" }, "阈值"],
    ["a sent claim with a frequency refusal behind it", { code: 0, message: "验证码已发送，请求过于频繁" }, "频繁"],
    // the tail veto reads the original separators: a bracket opened by a clause stop is a
    // refusal, not a sent code, and rejoining the tail with a commas hid it (2026-12-28 re-review)
    ["a bracket opened by a stop in the tail", { code: 0, message: "验证码已发送，限流（。未触发）" }, "限流"],
    ["a lifted state and a live list", { code: 0, message: "验证码已发送，限流已解除，黑名单生效" }, "黑名单"],
    // the words that joined the state tier in the two latest rounds were never added to the send
    // road's own copy of the list, so a body the check-in refused started the page's countdown
    // (2026-12-31 review); the last row names a noun only the shared machinery list carries
    ["a sent claim over a cap", { code: 0, message: "验证码已发送，cap exceeded" }, "cap"],
    ["a sent claim past a restriction", { code: 0, message: "验证码已发送，restriction exceeded" }, "restriction"],
    ["a sent claim on an empty balance", { code: 0, message: "验证码已发送，余额已耗尽" }, "耗尽"],
    ["a sent claim with the usage over", { code: 0, message: "验证码已发送，用量超限" }, "超限"],
    // the noun is in the shared machinery list and nowhere in the send road's own copy; the page's
    // whole-body road answers this one first, so the row pins the answer, not the sharing
    // (2026-12-31 review, measured by unwiring `machineryNamed` and watching every send row stay green)
  ]
  // the loop collects its misses: a mutation that broke five of these rows used to report
  // one of them, which is how a lane read the four it did not name as unpinned
  // (2026-12-31 review)
  const sentMisses = []
  for (const [label, body, keep] of rows429) {
    const got = await send(body)
    if (got.status !== 429) sentMisses.push(`${label}: wanted 429, got ${got.status}`)
    else if (got.body.ok !== undefined) sentMisses.push(`${label}: answered ok over a refusal`)
    else if (!new RegExp(keep).test(String(got.body.error ?? "")))
      // the row's own word, not any word from any row: the generic 发送失败 the plugin
      // writes for itself would satisfy an alternation, and then the test named for
      // keeping the vendor's sentence would not be asking that question
      // (2026-12-26 re-review)
      sentMisses.push(`${label}: lost the vendor's word ${keep}`)
  }
  assert.deepEqual(sentMisses, [], "every refusal sentence on the send road is a 429 that keeps its word")
  const http = await send({ code: 429, message: "发送太频繁" }, 429)
  assert.equal(http.status, 429, `an HTTP refusal is the page's 429 too (${http.status})`)
  assert.match(String(http.body.error ?? ""), /发送太频繁/, "and it keeps the vendor's sentence")
  // The success words still are success.
  // …and an aside beside a sent claim is still a sent claim: the state tier's own
  // asides (「未触发任何限流」, 「错误率 0%」) and a validity qualifier that carries a
  // refusal word (「过期无效」) must not paint 429 over a code that went out.
  const okRows = [
    { code: 0 },
    { code: 200, data: { code: 0 } },
    { code: 200 },
    { code: 0, message: "发送成功" },
    { code: 0, message: "验证码已发送，未触发任何限流" },
    // three of the four members of the send road's own claim list had no sentence that needed
    // them: the sweep deleted each and the page answered the same (2026-12-31 sweep). Each word
    // here stands where only that word can make the answer a sent claim, with a clause beside it
    // that would answer 429 on its own.
    { code: 0, message: "发送成功，其他账号的错误与此无关" },
    { code: 0, message: "成功发送，其他账号的错误与此无关" },
    { code: 0, message: "the code was sent, 其他账号的错误与此无关" },
    { code: 0, message: "发送成功，错误率 0%" },
    // …and the veto must not eat a shelf life or a past tense: 「过期无效」, 「旧的 code
    // 无效」 and 「发送记录中的异常已清理」 speak about a code that is not this one, and the
    // first cut of the widened list answered 429 over a code that went out
    // (2026-12-26 review)
    { code: 0, message: "验证码已发送，code 已刷新，旧的 code 无效" },
    { code: 0, message: "验证码已发送，发送记录中的异常已清理" },
    { code: 0, message: "验证码已发送，其他系统错误与此无关" },
    // a shelf life written with 无效 is still a shelf life, and 通道已失效 is not: one says
    // when this code stops working, the other says the channel is dead (2026-12-26 re-review)
    { code: 0, message: "验证码已发送，5分钟内无效" },
    // a shelf life written with 过时 is the same note written with 过期: it says when the
    // code stops working, not that this send failed (2026-12-26 re-review)
    { code: 0, message: "验证码已发送，10分钟内有效，过时无效" },
    { code: 0, message: "验证码已发送，10分钟内有效，逾期无效" },
    // an old code's death is shelf life, not a refusal to send this one
    { code: 0, message: "验证码已发送，旧的验证码已失效" },
  ]
  // the answer that must stay 200 collects too: one over-wide veto would otherwise
  // report only the first body it refused (2026-12-31 review)
  const okMisses = []
  for (const body of okRows) {
    const got = await send(body)
    if (got.status !== 200) okMisses.push(`a sent code answered ${got.status}: ${JSON.stringify(body)}`)
    else if (got.body.ok !== true) okMisses.push(`no countdown allowed: ${JSON.stringify(body)}`)
  }
  assert.deepEqual(okMisses, [], "every success body on the send road still answers sent")
})

test("the send reads a refusal at any wrapper depth, and a code-less answer is not a sent code", async () => {
  // The send's failure sentence was read through saidBy: the first non-blank
  // string and one `data` level. A refusal two levels down, or one under a
  // top-level success sentence, answered {"ok":true} and the page painted
  // 验证码已发送 over a code that never went (2026-12-19 review). And a body
  // with no code at all answered sent simply because code was NaN: {} and a
  // refusal the vendor numbered in no code ("手机号不存在") both started the
  // countdown. A sent code needs a positive signal (0/200, or success:true),
  // and retry advice rides with a sent code (「验证码已发送，如未收到请稍后重试」)
  // while a refusal tier word does not.
  const captcha = { lot_number: "l", captcha_output: "o", pass_token: "p", gen_time: "1" }
  const send = async (body, status = 200) => {
    const p = await CodarPlugin()
    const sms = p.auth.methods.find((x) => x.label === "科搭OAuth登录")
    const ctl = new AbortController()
    const opened = await sms.authorize({}, { signal: ctl.signal })
    const real = globalThis.fetch
    testables.nativeFetch = null
    globalThis.fetch = async (url, init) => {
      const u = String(url instanceof Request ? url.url : url)
      if (u.startsWith("http://127.0.0.1")) return real(url, init)
      if (new URL(u).pathname === "/v1/verification-code") return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } })
      return new Response(JSON.stringify({ detail: "Not Found" }), { status: 404 })
    }
    try {
      const sent = await pageFetch(`${opened.url}send`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone: "13800138000", captcha }),
      })
      return { status: sent.status, body: await sent.json() }
    } finally {
      globalThis.fetch = real
      ctl.abort()
    }
  }
  for (const [label, body] of [
    ["a refusal two levels down", { code: 200, data: { code: 200, data: { message: "发送过于频繁，请稍后再试" } } }],
    ["a refusal under a top-level success sentence", { code: 200, message: "验证码发送成功", data: { message: "发送失败" } }],
    ["a code-less refusal sentence", { message: "手机号不存在" }],
    ["an empty answer", {}],
    ["a refusal nested under error.detail", { code: 200, data: { code: 0, error: { detail: { message: "发送失败" } } } }],
    ["a numeric refusal nested under error.detail", { code: 200, data: { code: 0, error: { detail: { code: 500 } } } }],
    ["a stated 0 under error", { code: 200, error: { code: 0 } }],
  ]) {
    const got = await send(body)
    assert.equal(got.status, 429, `${label} is not a sent code (${got.status})`)
    assert.equal(got.body.ok, undefined, `${label} must not answer ok`)
  }
  for (const [label, body] of [
    ["a sent code with retry advice", { code: 0, message: "验证码已发送，如未收到请稍后重试" }],
    ["a success flag alone", { success: true }],
    ["the success wrapper with no inner code", { code: 200, data: {} }],
  ]) {
    const got = await send(body)
    assert.equal(got.status, 200, `${label} is a sent code (${got.status})`)
    assert.equal(got.body.ok, true, `${label} answers ok: ${JSON.stringify(body)}`)
  }
})


test("a refusal is the deepest wrapper's answer, and a balance it hides is no balance", async () => {
  // The wrapper can carry a refusal with live-looking fields beside it: an
  // inner 401 whose data still holds a token, an inner success:false whose
  // data still holds yesterday's numbers. unwrapped() walks past both to the
  // innermost object, so the gates saw only a token and a balance — the login
  // was saved and the card drew stale points from a refused read.
  const { login, pointsOf, agentPointsOf, claimFreeModel, unwrapped } = testables
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url")
  const good = `${b64({ alg: "HS256" })}.${b64({ username: "user_1", exp: Math.floor(Date.now() / 1000) + 3600 })}.sig`
  await withFetch({ "POST /v1/login": { body: { code: 200, data: { code: 401, message: "Invalid token", data: { token: good, username: "user_1" } } } } }, async () => {
    await assert.rejects(login("user_1", "pw"), (e) => e.code === "401", "a 401 between the envelope and the fields is the refusal")
  })
  await withFetch({ "POST /v1/gettoken": { body: { code: 200, data: { success: false, data: { token: 999, agent_token: 2 } } } } }, async () => {
    await assert.rejects(pointsOf(good, "user_1", {}), "a wrapped success:false hides no balance")
  })
  await withFetch({ "POST /v1/agent/balance": { body: { code: 200, data: { success: false, data: { balance: 77 } } } } }, async () => {
    await assert.rejects(agentPointsOf(good, "user_1", {}), "the agent balance too")
  })
  await withFetch(
    {
      "/api/codar/activities/free-model": { body: { code: 200, data: { status: "available", activity_id: "a1", free_until: Math.floor(Date.now() / 1000) + 3600 } } },
      "/api/codar/activities/free-model/claim": { body: { code: 200, data: { success: false, data: { message: "busy" } } } },
    },
    async () => {
      assert.equal(await claimFreeModel(good, {}), null, "a claim refused between wrapper and fields is no claim")
    },
  )
  // unwrapped still answers the innermost object (it is a reader, not a gate)
  assert.deepEqual(unwrapped({ data: { code: 401, data: { token: "x" } } }), { token: "x" })
})

test("a daily-sign answer wrapped twice reads the day's own statement, as the flat one does", async () => {
  // `{code:400, retry_after}` beside "24小时内仅可领取一次" is the day already
  // claimed, and the flat shape answers `done`. Two `data` levels in, the
  // deep-refusal walk returned the inner object before the wording was read,
  // so the same sentence was reported as a failed check-in.
  const p = await CodarPlugin()
  const until = Math.floor(Date.now() / 1000) + 3600
  const sign = { code: 200, data: { data: { code: 400, message: "24小时内仅可领取一次", retry_after: 3600 } } }
  const u = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 100, agent_token: 0 } },
      "/v1/daily-sign": { body: sign },
      "/v1/daily-sign/status": { body: { code: 200, data: { isSigned: true, retry_after: 3600 } } },
      "/api/codar/activities/mine": { body: { code: 200, data: [] } },
    },
    async () => p.auth.checkin(auth),
  )
  assert.equal(u.outcome, "done", `the wrapped day's statement is the same statement: ${JSON.stringify(u)}`)
  assert.match(u.message, /今天已领/)
  assert.ok(u.until > until - 60_000, "with the wait the vendor stated")
})

test("a wrapped refusal is a refusal, and a token the plugin cannot keep is not saved", async () => {
  // `{"code":200,"data":{"code":201,"status":"ip_verify_required","token":…}}`
  // passed the top-level business gate, and its temp token was returned as a
  // finished sign-in: a credential good for one vendor call, saved as the
  // account. A token with a newline, or one whose own exp has passed, was
  // saved the same way and then failed every request.
  const { login } = testables
  const wrapped = { "POST /v1/login": { body: { code: 200, data: { code: 201, status: "ip_verify_required", token: "TEMP" } } } }
  await withFetch(wrapped, async () => {
    // the classification, not merely "it threw": an empty `{}` refusal also
    // has a message once ApiError names it (2026-11-28 review)
    await assert.rejects(
      login("user_1", "pw"),
      (e) => String(e.code) === "201" && e.body?.status === "ip_verify_required" && !("token" in (e.body ?? {})) && !String(e.message).includes("TEMP"),
      "the wrapped IP check is not a sign-in",
    )
  })
  const newline = { "POST /v1/login": { body: { code: 200, data: { token: "abc\ndef" } } } }
  await withFetch(newline, async () => {
    await assert.rejects(login("user_1", "pw"), (e) => e.code === "unusable_token")
  })
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url")
  const gone = `${b64({ alg: "HS256" })}.${b64({ username: "user_1", exp: 1 })}.sig`
  await withFetch({ "POST /v1/login": { body: { code: 200, data: { token: gone } } } }, async () => {
    await assert.rejects(login("user_1", "pw"), (e) => e.code === "unusable_token", "a token that says it has expired is not kept")
  })
  const good = `${b64({ alg: "HS256" })}.${b64({ username: "user_1", exp: Math.floor(Date.now() / 1000) + 3600 })}.sig`
  await withFetch({ "POST /v1/login": { body: { code: 200, data: { token: good } } } }, async () => {
    const got = await login("user_1", "pw")
    assert.equal(got.token, good)
    assert.equal(got.username, "user_1")
  })
})

test("a vendor sentence that quotes a credential is cut before the page shows it", async () => {
  // A QR status answer is the vendor's own words, and a message that echoed
  // the token went into the page and into what wait() hands the host. The
  // vendor's answer is read by wechatStatusOf, which cuts the shape there.
  const { wechatStatusOf } = testables
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url")
  const real = `eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.${b64({ username: "user_1", exp: 9999999999 })}.${"A".repeat(43)}`
  const said = wechatStatusOf({ code: 200, data: { status: "FAILED", message: `失败 token=${real}` } })
  assert.equal(said.state, "error")
  assert.doesNotMatch(said.message, /eyJ/, "the token's shape is not in the sentence the page shows")
  assert.match(said.message, /失败/, "the vendor's own words are kept")
  // and the plugin hands exactly this read of the vendor's answer to the page
  const p = await CodarPlugin()
  const page = p.auth.methods.find((x) => x.label === "科搭OAuth登录")
  assert.equal(typeof page.authorize, "function")
})

test("a request that carries no credential sends no Authorization at all", async () => {
  // The QR sign-in asks for its code and polls it anonymously, as the
  // vendor's own web client does. A token that is not a string used to be
  // spelled into the header anyway: the vendor saw `Bearer undefined`, which
  // is not a token and says the request came from something else.
  const seen = []
  const real = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    seen.push({ url: String(url), auth: new Headers(init?.headers).get("authorization") })
    return new Response(JSON.stringify({ code: 200 }), { status: 200, headers: { "Content-Type": "application/json" } })
  }
  try {
    await testables.request("https://api.kuaipaper.com/v1/wechat/login/qrcode", { method: "POST" })
    await testables.request("https://api.kuaipaper.com/v1/wechat/login/status", { method: "POST", headers: { "Content-Type": "application/json" }, body: { scene: "s" }, token: "  " })
    await testables.request("https://api.kuaipaper.com/v1/codar/models", { token: "tok" })
  } finally {
    globalThis.fetch = real
  }
  assert.equal(seen[0].auth, null, "no token, no header")
  assert.equal(seen[1].auth, null, "a blank token is no token")
  assert.equal(seen[2].auth, "Bearer tok", "and a real one is still sent")
})

test("a renewal failure never carries the token into the sentence the host keeps", async () => {
  // The host writes failed renewals to its own file, and the request that
  // failed carried the token: a vendor that echoes it in its message would
  // put a credential on disk.
  const p = await CodarPlugin()
  const live = { type: "oauth", access: TOKEN, refresh: TOKEN, expires: expiresAt(TOKEN) }
  const leaked = `bad token ${TOKEN} refused`
  await withFetch({ "POST /v1/token/refresh": { status: 500, body: { detail: leaked } } }, async () => {
    const e = await p.auth.refresh(live).catch((x) => x)
    assert.ok(e instanceof Error, "a failed renewal still throws")
    assert.ok(!e.message.includes(TOKEN), `the token reached the host: ${e.message}`)
    assert.ok(e.message.trim(), "and the sentence is not emptied out")
  })
})

test("a QR status the vendor answers with 404 is an expired code, not a broken page", async () => {
  // The vendor states a scene it no longer knows with an HTTP status instead
  // of a business code. Read as a thrown error, the page showed a failure and
  // kept polling; read as an expiry, the person is told to scan the new code.
  // The page's own URLs go to the page: only the vendor's hosts are stubbed,
  // or the test would answer its own POSTs (see withFetch's note).
  const p = await CodarPlugin()
  const wechat = p.auth.methods.find((x) => x.label === "科搭OAuth登录")
  const real = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    const u = String(url)
    if (u.startsWith("http://127.0.0.1:")) return real(u, init)
    if (u.includes("/v1/wechat/login/qrcode")) {
      return new Response(JSON.stringify({ code: 200, data: { scene: "s-gone", qr_url: "https://codar-web.speedai.com/qr.png" } }), { status: 200 })
    }
    return new Response(JSON.stringify({ message: "二维码已过期" }), { status: 404 })
  }
  const ctl = new AbortController()
  try {
    const opened = await wechat.authorize({}, { signal: ctl.signal })
    const answered = await (await real(`${opened.url}status`, { method: "POST", headers: { "Content-Type": "application/json", Origin: new URL(opened.url).origin }, body: JSON.stringify({ scene: "s-gone" }) })).json()
    assert.equal(answered.state, "expired", `a 404 was not read as an expiry: ${JSON.stringify(answered)}`)
    assert.equal(answered.message, "", "and the HTTP expiry answers the same message field as the reader's own")
  } finally {
    ctl.abort()
    globalThis.fetch = real
  }
})

test("a plain SMS sign-in still asks for a login code and calls login", async () => {
  // The page is the sign-in it always is, and the code is asked for with type
  // "login" — never the vendor's "ip_verify", which belongs to a check this
  // plugin no longer runs (the person finishes it in Codar's own app).
  const p = await CodarPlugin()
  await withFetch({ "POST /v1/login": { body: { code: 400, message: "用户名或密码错误" } } }, async () => {
    await p.auth.methods.find((x) => x.label === "科搭账号密码登录").authorize({ username: "user_reset", password: "pw" })
  })
  const fresh = mkToken({ username: "user_1", exp: Math.floor(Date.now() / 1000) + 604800 })
  const smsMethod = p.auth.methods.find((x) => x.label === "科搭OAuth登录")
  const opened = await smsMethod.authorize({}, {})
  const calls = []
  const realFetch = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    const u = String(url)
    if (u.startsWith("http://127.0.0.1:")) return realFetch(u, init)
    calls.push({ url: u, body: init?.body ? JSON.parse(init.body) : null })
    if (u.includes("/v1/verification-code")) return new Response(JSON.stringify({ code: 200 }), { status: 200 })
    return new Response(JSON.stringify({ code: 200, token: fresh, username: "user_1" }), { status: 200 })
  }
  try {
    await pageFetch(`${opened.url}send`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ phone: "13900139000", captcha: { lot_number: "l", captcha_output: "o", pass_token: "p", gen_time: "1" } }),
    })
    await pageFetch(`${opened.url}verify`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ phone: "13900139000", code: "654321" }) })
    const answered = await opened.callback()
    assert.equal(answered.refresh, fresh)
    assert.equal(calls.find((c) => c.url.includes("/v1/verification-code")).body.type, "login")
    assert.ok(calls.some((c) => c.url.endsWith("/v1/login")), "a plain sign-in goes to /v1/login")
    assert.ok(!calls.some((c) => c.url.includes("/v1/user/verify_ip")), "and never to the IP check")
  } finally {
    globalThis.fetch = realFetch
  }
})

test("an SMS code the vendor echoes back is not printed on the page", async () => {
  // In the plain flow the code goes out as the password field; a refusal that
  // quotes what it was sent would put the code on the local page. The exact
  // code this attempt sent is cut, and the rest of the vendor's sentence stays.
  const p = await CodarPlugin()
  const smsMethod = p.auth.methods.find((x) => x.label === "科搭OAuth登录")
  const ctl = new AbortController()
  const opened = await smsMethod.authorize({}, { signal: ctl.signal })
  const realFetch = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    const u = String(url)
    if (u.startsWith("http://127.0.0.1:")) return realFetch(u, init)
    if (u.includes("/v1/verification-code")) return new Response(JSON.stringify({ code: 200 }), { status: 200 })
    return new Response(JSON.stringify({ code: 400, message: "验证码 246802 已失效" }), { status: 200 })
  }
  try {
    await pageFetch(`${opened.url}send`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ phone: "13900139001", captcha: { lot_number: "l", captcha_output: "o", pass_token: "p", gen_time: "1" } }),
    })
    const refused = await (await pageFetch(`${opened.url}verify`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ phone: "13900139001", code: "246802" }) })).json()
    assert.ok(!JSON.stringify(refused).includes("246802"), `the code reached the page: ${JSON.stringify(refused)}`)
    assert.match(refused.error, /已失效/, "the vendor's own reason is still said")
  } finally {
    ctl.abort()
    globalThis.fetch = realFetch
  }
})

test("the scan status reads the vendor's words as the page's own states", () => {
  // The vendor's web app upper-cases the status and compares it against three
  // success words, "expired", "scanned" and the phone-required ones; business
  // code 404 is its other way of saying the code expired.
  const { wechatStatusOf, wechatQrOf } = testables
  const done = wechatStatusOf({ code: 200, data: { status: "success", token: TOKEN, username: "user_1" } })
  assert.deepEqual(done, { state: "done", token: TOKEN, username: "user_1", message: "" })
  // Every state answers a message string: the page reads `message` on every
  // answer, so a state that has nothing to say answers an empty one rather
  // than a key the caller has to test for. Waiting passes on a vendor sentence
  // when it wrote one for an unusual state (2026-12-23 review; corrected
  // 2026-12-24: the claim was "empty on every road that is not a refusal")
  for (const [label, body] of [
    ["scanned", { data: { status: "scanned" } }],
    ["expired", { data: { status: "expired" } }],
    ["waiting", { data: { status: "pending" } }],
    ["error", { data: { status: "FAILED" } }],
  ]) {
    const got = wechatStatusOf(body)
    assert.ok("message" in got, `${label} answers a message key`)
    assert.equal(typeof got.message, "string", `${label}'s message is a string`)
  }
  // The scene reader ran no refusal walk at all: a refusal that still carried
  // a scene and an image URL was drawn and polled by the page (2026-12-20
  // review).
  const scene = "https://mp.weixin.qq.com/cgi-bin/showqrcode?ticket=t"
  assert.deepEqual(wechatQrOf({ code: 200, data: { scene: "s", qr_url: scene } }), { scene: "s", qrUrl: scene }, "the vendor's own shape still draws")
  assert.equal(wechatQrOf({ code: 503, data: { scene: "s", qr_url: scene } }), null, "a top-level refusal is no scene")
  assert.equal(wechatQrOf({ code: 200, data: { code: 500, message: "系统繁忙", scene: "s", qr_url: scene } }), null, "nor is one under data")
  assert.equal(wechatQrOf({ code: 200, error: { code: 500 }, data: { scene: "s", qr_url: scene } }), null, "nor one under error")
  assert.equal(wechatStatusOf({ data: { status: "AUTHORIZED", token: TOKEN } }).state, "done", "the case is not the vendor's")
  assert.equal(wechatStatusOf({ data: { status: "completed", token: TOKEN } }).state, "done")
  assert.equal(wechatStatusOf({ data: { status: "scanned" } }).state, "scanned")
  assert.equal(wechatStatusOf({ data: { status: "expired" } }).state, "expired")
  assert.equal(wechatStatusOf({ code: 404, message: "二维码已过期" }).state, "expired", "a 404 is the vendor's other way of saying it")
  // ...and a stale success body beside that 404 is not a sign-in: the code ran
  // out, and finishing the page on the token it still carries signed in on a
  // code the vendor had already closed.
  assert.equal(
    wechatStatusOf({ code: 404, data: { status: "SUCCESS", token: TOKEN } }).state,
    "expired",
    "an expired code is no sign-in, whatever body stands beside it",
  )
  assert.equal(
    wechatStatusOf({ code: 200, data: { code: 404, status: "SUCCESS", token: TOKEN } }).state,
    "expired",
    "the same 404 under a data wrapper is the same expiry",
  )
  assert.equal(wechatStatusOf({ data: { status: "required_bind_phone" } }).state, "error", "an unbound WeChat is a sign-in the vendor will not finish")
  assert.match(wechatStatusOf({ data: { status: "bind_phone_required" } }).message, /绑定手机号/)
  // the vendor's own list is BIND_PHONE / REQUIRE_PHONE_BINDING /
  // BIND_PHONE_REQUIRED; a spelling outside it is "waiting" like any other
  // word it does not know, so nothing is claimed either way
  assert.equal(wechatStatusOf({ data: { status: "BINDING_PHONE_REQUIRED" } }).state, "waiting")
  // a scan that lands on the IP check points at the sign-in that completes it
  assert.equal(wechatStatusOf({ data: { status: "required_ip_verify" } }).state, "error")
  assert.match(wechatStatusOf({ data: { status: "ip_verify_required" } }).message, /科搭OAuth登录/)
  assert.equal(wechatStatusOf({ data: { status: "waiting" } }).state, "waiting")
  // the poll's own success sentence is not news about the sign-in, and the
  // page's own "请使用微信扫码" is what should stand
  assert.equal(wechatStatusOf({ code: 200, message: "查询成功", data: { status: "pending" } }).message, "")
  assert.equal(wechatStatusOf({ code: 200, message: "系统维护中", data: { status: "pending" } }).message, "系统维护中", "an unusual sentence still reaches the person")
  assert.equal(wechatStatusOf({ data: { status: "SUCCESS" } }).state, "error", "a success with no token is not a sign-in")
  // Nor is one whose token the plugin cannot keep: the host would save it and
  // the card would then say the token cannot be read, after a page that said
  // the sign-in succeeded.
  const unreadable = wechatStatusOf({ data: { status: "SUCCESS", token: "ab cd" } })
  assert.equal(unreadable.state, "error", "a success carrying an unusable token is not a sign-in")
  assert.match(unreadable.message, /令牌/)
  assert.equal(
    wechatStatusOf({ data: { status: "SUCCESS", token: mkToken({ username: "user_1", exp: Math.floor(Date.now() / 1000) - 10 }) } }).state,
    "error",
    "an expired token is no sign-in either",
  )
  assert.equal(wechatStatusOf({}).state, "waiting", "an answer that says nothing is not done")
  assert.deepEqual(wechatQrOf({ data: { scene: "s1", qr_url: "https://codar-web.speedai.com/qr/s1.png" } }), { scene: "s1", qrUrl: "https://codar-web.speedai.com/qr/s1.png" })
  assert.equal(wechatQrOf({ data: { scene: "s1" } }), null, "a code without an image is no code")
  // The image is a src in the sign-in page's browser: an answer that points it
  // anywhere else (a loopback service, a scheme, the gateway) is no code.
  const { qrImageURL } = testables
  assert.equal(qrImageURL("https://codar-web.speedai.com/a.png"), true)
  assert.equal(qrImageURL("https://api.kuaipaper.com/a.png"), true)
  // The vendor answers the code with WeChat's own image endpoint now
  // (measured 2026-11-21: https://mp.weixin.qq.com/cgi-bin/showqrcode?ticket=…),
  // not an image on its own hosts. That endpoint is the one path allowed
  // there; anything else on the host is not this code.
  const wechatQr = "https://mp.weixin.qq.com/cgi-bin/showqrcode?ticket=abc"
  assert.equal(qrImageURL(wechatQr), true, "the WeChat-hosted code is the code")
  assert.deepEqual(wechatQrOf({ data: { scene: "s1", qr_url: wechatQr } }), { scene: "s1", qrUrl: wechatQr })
  for (const bad of ["http://codar-web.speedai.com/a.png", "https://127.0.0.1:8080/x", "https://codar-web.speedai.com:8443/a.png", "https://user:pw@codar-web.speedai.com/a.png", "javascript:alert(1)", "data:image/png;base64,AA", "file:///etc/passwd", "https://evil.example/a.png", "https://api.claw.speedai.com/a.png", "https://mp.weixin.qq.com/cgi-bin/other?ticket=a", "https://mp.weixin.qq.com/", "http://mp.weixin.qq.com/cgi-bin/showqrcode?ticket=a", "https://mp.weixin.qq.com:8443/cgi-bin/showqrcode?ticket=a", "https://user@mp.weixin.qq.com/cgi-bin/showqrcode?ticket=a"]) {
    assert.equal(qrImageURL(bad), false, bad)
    assert.equal(wechatQrOf({ data: { scene: "s1", qr_url: bad } }), null, bad)
  }
  // The check-in's day word is not a success for the sign-in: the family's
  // refusal walk exempts it only where the day's claim is the question, so a
  // status or a scene carrying it is refused here like any other reader
  // (2026-12-21 review).
  assert.equal(wechatStatusOf({ code: "already_claimed", data: { status: "SUCCESS", token: TOKEN } }).state, "error", "already_claimed beside a SUCCESS body is not a sign-in")
  assert.equal(wechatStatusOf({ code: 200, data: { code: "already_claimed", status: "SUCCESS", token: TOKEN } }).state, "error", "and the same word under data is the same refusal")
  assert.equal(wechatQrOf({ code: "already_claimed", data: { scene: "s1", qr_url: scene } }), null, "a day word is no scene")
})

test("a leaked page link cannot stack vendor long-polls or churn the QR code", async () => {
  // The SMS side keeps its own server-side cooldown and submit budget, so a
  // script that found the page's URL stops at the listener. The QR side had
  // nothing: every /qr asked the vendor for a fresh code and every /status
  // held one of the vendor's long-polls open, and a hundred in parallel is a
  // hundred open requests behind the page's random path. The listener now
  // takes one live call per route at a time — the page itself always waits
  // for the answer before asking again, so a person never meets the rule —
  // and each route carries a generous total for the listener's whole life.
  const { startSignIn } = await import("../lib/signinpage.mjs")
  let qrAsked = 0
  let statusAsked = 0
  let holdRelease
  const hold = new Promise((r) => (holdRelease = r))
  const page = await startSignIn({
    qrcode: async () => {
      qrAsked += 1
      return { scene: "scene-1", qrUrl: "https://codar-web.speedai.com/qr.png" }
    },
    status: async () => {
      statusAsked += 1
      await hold
      return { state: "waiting" }
    },
    maxQrCalls: 2,
    maxStatusCalls: 2,
  })
  const post = async (route, body = {}) => {
    const res = await pageFetch(`${page.url}${route}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
    return { status: res.status, json: await res.json().catch(() => null) }
  }
  try {
    // one live poll: the second, while the first is still open, is refused
    // here and the vendor is never held twice
    const first = post("status", { scene: "scene-1" })
    await new Promise((r) => setTimeout(r, 10))
    let stacked
    try {
      stacked = await post("status", { scene: "scene-1" })
    } finally {
      holdRelease()
    }
    assert.equal(stacked.status, 429, "a stacked poll is refused")
    assert.equal(statusAsked, 1, "and the vendor saw only the first")
    assert.equal((await first).status, 200, "the live poll answered normally")

    // sequential polls keep working until the route's own total
    const again = await post("status", { scene: "scene-1" })
    assert.equal(again.status, 200, "a page polling at its own pace is not punished")
    const spent = await post("status", { scene: "scene-1" })
    assert.equal(spent.status, 429, "past the budget the listener answers, not the vendor")
    assert.equal(statusAsked, 2, "the refused call never left the page")

    // the QR route: same shape, its own total
    assert.equal((await post("qr")).status, 200)
    assert.equal((await post("qr")).status, 200)
    const churn = await post("qr")
    assert.equal(churn.status, 429, "the third code is refused here")
    assert.equal(qrAsked, 2, "the vendor issued only the two")
    assert.match(churn.json.error ?? "", /过多/, "a refusal words the limit")

    // the budget is the listener's own: a fresh page starts fresh
    const page2 = await startSignIn({
      qrcode: async () => ({ scene: "s", qrUrl: "https://codar-web.speedai.com/x.png" }),
      status: async () => ({ state: "waiting" }),
      maxQrCalls: 2,
      maxStatusCalls: 2,
    })
    try {
      assert.equal(await post2(page2, "qr"), 200, "a new page gets its own budget")
    } finally {
      page2.close()
    }
  } finally {
    page.close()
  }
})

const post2 = async (page, route, body = {}) => (await pageFetch(`${page.url}${route}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })).status

test("the QR page shows the vendor's image, polls to a token, and never sees the token", async () => {
  const { startSignIn } = await import("../lib/signinpage.mjs")
  const asked = []
  let polled = 0
  const page = await startSignIn({
    qrcode: async () => {
      asked.push("qr")
      return { scene: "scene-1", qrUrl: "https://codar-web.speedai.com/qr.png" }
    },
    status: async (scene) => {
      asked.push(scene)
      polled += 1
      return polled < 2 ? { state: "scanned" } : { state: "done", token: TOKEN, username: "user_1" }
    },
    pollMs: 10,
  })
  try {
    const html = await (await fetch(page.url)).text()
    assert.match(html, /<title>登录科搭 Codar<\/title>/)
    assert.match(html, /扫码登录/)
    assert.match(html, /手机号登录/, "both ways in are on the one page")
    assert.match(html, /\/qr/, "the page asks this listener for the code, not the vendor")

    const qr = await (await pageFetch(`${page.url}qr`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).json()
    assert.deepEqual(qr, { scene: "scene-1", qr_url: "https://codar-web.speedai.com/qr.png" })

    const first = await (await pageFetch(`${page.url}status`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ scene: "scene-1" }) })).json()
    assert.deepEqual(first, { state: "scanned", message: "" })
    const second = await (await pageFetch(`${page.url}status`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ scene: "scene-1" }) })).json()
    assert.equal(second.state, "done")
    assert.ok(!JSON.stringify(second).includes(TOKEN), "the token never reaches the page")

    const got = await page.wait()
    assert.equal(got.token, TOKEN, "the caller gets the credential instead")
    assert.equal(got.username, "user_1")
  } finally {
    page.close()
  }
})

test("the page's last screen is built from the card's own pieces, not a second design", async () => {
  // The end screens used to carry their own tick box and sizes, so the page
  // changed design at the moment it ended. They now reuse the card's brand
  // mark box and its type scale; this pins that shape, and the two rules the
  // shape depends on: the sign-in's heading and hint must make way for the
  // end screen's, and `hidden` must beat the page's own display rules.
  const { startSignIn } = await import("../lib/signinpage.mjs")
  const page = await startSignIn({ verify: { sendCode: async () => {}, verifyCode: async () => null, phone: "13800138000" } })
  try {
    const html = await (await fetch(page.url)).text()
    // tabindex "-1" is the end screen's own focus target: the element the
    // person was typing in is hidden when the page ends, and a screen reader
    // left on BODY announces nothing (2026-11-27 review).
    assert.match(html, /<div class="end" id="done"[^>]*hidden>/, "the success screen is the card's last panel")
    assert.match(html, /<div class="end" id="bad"[^>]*hidden>/, "and so is the failure screen")
    assert.match(html, /<div class="end" id="done" tabindex="-1"/, "the end screen can take focus")
    assert.match(html, /<div class="mark ok">/, "the mark is the card's own brand box, in green")
    assert.match(html, /<div class="mark bad">/, "... and in red")
    assert.match(html, /<h2>登录成功<\/h2>/)
    assert.match(html, /<h2>无法完成登录<\/h2>/)
    assert.match(html, /<p id="bad-why">科搭没有接受这次登录。<\/p>/, "the vendor's reason gets a line of its own")
    assert.match(html, /main\.ended > h1, main\.ended > p\.hint \{ display: none \}/, "the sign-in's heading and hint step aside")
    assert.match(html, /\[hidden\] \{ display: none !important \}/, "hidden beats the page's own display rules")
  } finally {
    page.close()
  }
})

test("the page hands the vendor's captcha widget the captchaId itself, not a variable", async () => {
  // The page's script said `captchaId: ${captchaId}`, which is a template
  // splice that never happens (the script is not a template): the page read a
  // variable of its own, had none, and the widget threw on undefined. The
  // page's own words ("人机验证加载失败") hid it, so only an opened page showed
  // it. The id must be a string literal in what the page parses.
  const { startSignIn, DEFAULT_CAPTCHA_ID } = await import("../lib/signinpage.mjs")
  const page = await startSignIn({ verify: { sendCode: async () => {}, verifyCode: async () => null, hint: "h", phone: "13800138000" } })
  try {
    const html = await (await fetch(page.url)).text()
    const script = html.slice(html.indexOf("<script>") + 8, html.lastIndexOf("</script>"))
    assert.ok(script.includes(`captchaId: ${JSON.stringify(DEFAULT_CAPTCHA_ID)}`), "the id is a literal in the script")
    assert.ok(!script.includes("${"), "no template splice was left unexpanded in the script")
    // the id is quoted: a value with quotes, angle brackets or a closing script
    // tag cannot end the literal, the attribute context, or the block
    const oddId = 'a"</script><b>${x}'
    const odd = await startSignIn({ captchaId: oddId, sendCode: async () => {}, verifyCode: async () => null })
    try {
      const got = await (await fetch(odd.url)).text()
      const body = got.slice(got.indexOf("<script>") + 8, got.lastIndexOf("</script>"))
      assert.ok(body.includes(`captchaId: ${JSON.stringify(oddId).replace(/</g, "\\u003c")}`), "quoted, with no < left to end the block")
      assert.equal(got.match(/<\/script>/g).length, 1, "one script block, whatever the value")
    } finally {
      odd.close()
    }
  } finally {
    page.close()
  }
})

test("a poll's own tab does not rewrite the tab the page last announced", async () => {
  // The /status handler wrote the poll's tab back into the shared `tab`, and a
  // poll that was already in flight when the person switched sides put the old
  // side back — the next request that names no tab was then judged against the
  // tab the person had left (2026-12-19 review). The poll is still judged by
  // the tab it was made on; only the shared "page is on" tab stays the page's.
  const { startSignIn } = await import("../lib/signinpage.mjs")
  let call = 0
  const page = await startSignIn({
    qrcode: async () => ({ scene: "scene-1", qrUrl: "https://codar-web.speedai.com/qr.png" }),
    status: async () => {
      call += 1
      return call === 1 ? { state: "waiting" } : { state: "error", message: "扫码登录失败" }
    },
    pollMs: 60000,
  })
  try {
    const json = (body) => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
    let r = await pageFetch(`${page.url}tab`, json({ tab: "sms" }))
    assert.equal((await r.json()).tab, "sms")
    // a poll made on the QR side, answered while the page is on SMS
    r = await pageFetch(`${page.url}status`, json({ scene: "scene-1", tab: "scan" }))
    assert.equal((await r.json()).state, "waiting")
    // a later request that names no tab is read against the tab the page is
    // on (SMS): the failure is held for the QR tab, not answered to the host
    r = await pageFetch(`${page.url}status`, json({ scene: "scene-1" }))
    assert.equal(r.status, 200)
    const pending = await Promise.race([page.wait().then(() => "settled"), new Promise((res) => setTimeout(() => res("pending"), 400))])
    assert.equal(pending, "pending", "the failed QR poll ended the sign-in while the page was on the SMS tab")
  } finally {
    page.close()
  }
})

test("a QR failure that lands after a switch to SMS is held for the QR tab", async () => {
  // The decision read the tab the poll was made on, frozen when the handler
  // started: a QR long poll in flight for up to 35 s while the person moved to
  // the SMS form ended the sign-in with 扫码登录失败 the moment the vendor
  // answered, and closed the page under a code they were typing. The page's
  // own guarded() parks that answer for the QR tab; the listener now judges by
  // the side the person is on when the answer lands (2026-12-19 review).
  const { startSignIn } = await import("../lib/signinpage.mjs")
  let release
  const held = new Promise((res) => { release = res })
  let arrived
  const entered = new Promise((res) => { arrived = res })
  const page = await startSignIn({
    qrcode: async () => ({ scene: "scene-3", qrUrl: "https://codar-web.speedai.com/qr.png" }),
    status: async () => { arrived(); await held; return { state: "error", message: "扫码登录失败" } },
    pollMs: 60000,
  })
  try {
    const json = (body) => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
    // the poll is made on the QR side and stays in flight; wait for the
    // handler to actually be inside it — a fixed sleep raced the request's
    // own delivery under load and landed the switch first (2026-12-23 review)
    const poll = pageFetch(`${page.url}status`, json({ scene: "scene-3", tab: "scan" }))
    await entered
    // the person moves to SMS, then the vendor answers the QR poll
    const switched = await pageFetch(`${page.url}tab`, json({ tab: "sms" }))
    assert.equal((await switched.json()).tab, "sms")
    release()
    const answered = await (await poll).json()
    assert.equal(answered.state, "error")
    const state = await Promise.race([page.wait().then(() => "settled"), new Promise((res) => setTimeout(() => res("pending"), 400))])
    // the page holds it for the QR tab; the listener must not answer the host
    // with a failure over the SMS form
    assert.equal(state, "pending", "a QR failure ending the sign-in after the switch to SMS")
  } finally {
    page.close()
  }
})

test("a script's own /tab cannot settle a failure the page is holding", async () => {
  // The hold was written as "the announcement count grew and the shared tab
  // says SMS", so a script that POSTed {tab:"scan"} between the page's
  // announcement and the answer turned the tab back and the QR failure
  // settled the sign-in — the very thing the page's own guarded() holds
  // (2026-12-19 review). The announcement count alone carries the hold.
  const { startSignIn } = await import("../lib/signinpage.mjs")
  let release
  const held = new Promise((res) => { release = res })
  let arrived
  const entered = new Promise((res) => { arrived = res })
  const page = await startSignIn({
    qrcode: async () => ({ scene: "scene-5", qrUrl: "https://codar-web.speedai.com/qr.png" }),
    status: async () => { arrived(); await held; return { state: "error", message: "扫码登录失败" } },
    pollMs: 60000,
  })
  try {
    const json = (body) => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
    const poll = pageFetch(`${page.url}status`, json({ scene: "scene-5", tab: "scan" }))
    await entered
    await pageFetch(`${page.url}tab`, json({ tab: "sms" })) // the page moves to SMS
    await pageFetch(`${page.url}tab`, json({ tab: "scan" })) // a script's word
    release()
    const answered = await (await poll).json()
    assert.equal(answered.state, "error")
    const state = await Promise.race([page.wait().then(() => "settled"), new Promise((res) => setTimeout(() => res("pending"), 400))])
    assert.equal(state, "pending", "a script's /tab settled a failure the page was holding")
  } finally {
    page.close()
  }
})

test("a page that announces its side again still holds the failure", async () => {
  // The announcement count moved only when the side changed, so after a reload
  // — where the listener still holds the tab from before and the fresh page
  // starts on QR — the page's first announcement of SMS was no change at all
  // and could hold nothing: the QR failure ended a sign-in the person was
  // doing by SMS (2026-12-19 review). What may hold a failure is the page's
  // word about its side, not a change of it.
  const { startSignIn } = await import("../lib/signinpage.mjs")
  let release
  const held = new Promise((res) => { release = res })
  let arrived
  const entered = new Promise((res) => { arrived = res })
  const page = await startSignIn({
    qrcode: async () => ({ scene: "scene-6", qrUrl: "https://codar-web.speedai.com/qr.png" }),
    status: async () => { arrived(); await held; return { state: "error", message: "扫码登录失败" } },
    pollMs: 60000,
  })
  try {
    const json = (body) => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
    await pageFetch(`${page.url}tab`, json({ tab: "sms" })) // before the reload: the listener holds SMS
    const poll = pageFetch(`${page.url}status`, json({ scene: "scene-6", tab: "scan" })) // the fresh page is on QR
    await entered
    const said = await (await pageFetch(`${page.url}tab`, json({ tab: "sms" }))).json()
    assert.equal(said.tab, "sms")
    release()
    const answered = await (await poll).json()
    assert.equal(answered.state, "error")
    const state = await Promise.race([page.wait().then(() => "settled"), new Promise((res) => setTimeout(() => res("pending"), 400))])
    assert.equal(state, "pending", "the page's own announcement could not hold the failure")
  } finally {
    page.close()
  }
})

test("a /tab a script sends cannot end a sign-in the page is doing by SMS", async () => {
  // Reading the terminal failure against the announced tab made any POST /tab
  // authoritative: a script on the leaked URL could send {tab:"scan"} while
  // the person was typing an SMS code, and the next QR failure ended the
  // sign-in the page's own guarded() was holding for the QR tab. The page
  // names its own side in every poll, and that word outranks an announcement
  // (2026-12-19 review).
  const { startSignIn } = await import("../lib/signinpage.mjs")
  const page = await startSignIn({
    qrcode: async () => ({ scene: "scene-4", qrUrl: "https://codar-web.speedai.com/qr.png" }),
    status: async () => ({ state: "error", message: "扫码登录失败" }),
    pollMs: 60000,
  })
  try {
    const json = (body) => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
    await pageFetch(`${page.url}tab`, json({ tab: "sms" }))
    await pageFetch(`${page.url}tab`, json({ tab: "scan" })) // the script's word
    const answered = await (await pageFetch(`${page.url}status`, json({ scene: "scene-4", tab: "sms" }))).json()
    assert.equal(answered.state, "error")
    const state = await Promise.race([page.wait().then(() => "settled"), new Promise((res) => setTimeout(() => res("pending"), 400))])
    assert.equal(state, "pending", "a script's /tab ended the sign-in while the page was on SMS")
  } finally {
    page.close()
  }
})

test("a reloaded page's own poll is read by the side it names, not the side before it", async () => {
  // A reload starts a fresh page on the QR tab while the listener still held
  // the SMS side from before: its poll was held, the page ended its own
  // screen, and the host sat on the sign-in until the TTL. The poll names the
  // side the page is on; an announcement older than the poll does not
  // outrank it (2026-12-19 review).
  const { startSignIn } = await import("../lib/signinpage.mjs")
  const page = await startSignIn({
    qrcode: async () => ({ scene: "scene-5", qrUrl: "https://codar-web.speedai.com/qr.png" }),
    status: async () => ({ state: "error", message: "该账号当前网络需要短信安全验证" }),
    pollMs: 60000,
  })
  try {
    const json = (body) => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
    await pageFetch(`${page.url}tab`, json({ tab: "sms" }))
    // the fresh page is on the QR side and asks about its own scene
    const answered = await (await pageFetch(`${page.url}status`, json({ scene: "scene-5", tab: "scan" }))).json()
    assert.equal(answered.state, "error")
    const answer = await Promise.race([page.wait(), new Promise((res) => setTimeout(() => res("timeout"), 2000))])
    assert.notEqual(answer, "timeout", "the reloaded page's failure never reached the host")
    assert.match(answer.error, /短信安全验证/, "and it is the vendor's sentence")
  } finally {
    page.close()
  }
})

test("a QR state the vendor will not finish settles the wait, not five minutes later", async () => {
  // The page stopped polling on an error, but the listener's deferred never
  // settled: magpie sat on the sign-in dialog until the page's TTL ran out,
  // long after the browser had said the account needs the SMS method.
  const { startSignIn } = await import("../lib/signinpage.mjs")
  const page = await startSignIn({
    qrcode: async () => ({ scene: "scene-2", qrUrl: "https://codar-web.speedai.com/qr.png" }),
    status: async () => ({ state: "error", message: "该账号当前网络需要短信安全验证：请改用「科搭OAuth登录」里的手机号登录" }),
    pollMs: 10,
  })
  try {
    // the page's own status poll is what makes the listener ask the vendor
    const polled = await (await pageFetch(`${page.url}status`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ scene: "scene-2" }) })).json()
    assert.equal(polled.state, "error")
    const answer = await Promise.race([
      page.wait(),
      new Promise((r) => setTimeout(() => r("timeout"), 2000)),
    ])
    // settling before the race's own deadline is the proof; a wall-clock
    // bound here only rebuilt that deadline out of the machine's load
    assert.notEqual(answer, "timeout", "wait() answered without the TTL running out")
    assert.match(answer.error, /短信安全验证/, "and the vendor's sentence is the answer")
    assert.equal(answer.token, undefined, "no token is invented")
  } finally {
    page.close()
  }
})

// pageCall sends one request to a local sign-in page with headers of the
// test's choosing. fetch() will not let a caller set Host, and that header is
// the whole point of the check: a browser reached through DNS rebinding sends
// its own name there.
// The page's own request, as a browser sends it: a POST carries the page's
// Origin, a page load does not. A caller that wants the header to be absent
// says so explicitly with `origin: false`.
// The page's own browser request: a POST carries the page's Origin, and the
// listener now requires it (a request with none is what a local program sends).
const pageFetch = (url, init = {}) =>
  fetch(url, { ...init, headers: { ...(init.headers ?? {}), Origin: new URL(String(url)).origin } })

const pageCall = (url, { method = "GET", headers = {}, body = "", origin } = {}) =>
  new Promise((resolve, reject) => {
    const u = new URL(url)
    const said = { ...headers }
    if (origin === false) delete said.Origin
    else if (origin) said.Origin = origin
    else if (method === "POST" && !("Origin" in said) && !("origin" in said)) said.Origin = `http://${u.host}`
    const req = httpRequest({ host: u.hostname, port: u.port, path: u.pathname, method, headers: said }, (res) => {
      let text = ""
      res.on("data", (d) => (text += d))
      res.on("end", () => resolve({ status: res.statusCode, text }))
    })
    req.on("error", reject)
    if (body) req.write(body)
    req.end()
  })

test("a local sign-in page answers its own origin only, and only JSON", async () => {
  // The path token is the real secret, and the page is loopback-only. What is
  // checked here is the browser that knows the path but is not this page: DNS
  // rebinding (evil.com resolving to 127.0.0.1, so Host is evil.com) and a
  // cross-site text/plain POST (a simple request, which no preflight stands
  // before).
  const { startSignIn } = await import("../lib/signinpage.mjs")
  const sms = await startSignIn({ sendCode: async () => {}, verifyCode: async () => ({ token: TOKEN, username: "user_1" }) })
  const qr = await startSignIn({
    sendCode: async () => {},
    verifyCode: async () => ({ token: TOKEN, username: "user_1" }),
    qrcode: async () => ({ scene: "scene-1", qrUrl: "https://codar-web.speedai.com/qr.png" }),
    status: async () => ({ state: "waiting" }),
  })
  try {
    for (const [label, page, path, body] of [
      ["SMS", sms, "verify", { phone: "13800138000", code: "123456" }],
      ["QR", qr, "qr", {}],
    ]) {
      const url = new URL(page.url)
      const real = `127.0.0.1:${url.port}`
      const at = `${page.url}${path}`
      const json = JSON.stringify(body)

      const rebound = await pageCall(at, { method: "POST", headers: { Host: "evil.example", "Content-Type": "application/json" }, body: json })
      assert.equal(rebound.status, 403, `${label}: a foreign Host was answered`)

      const crossSite = await pageCall(at, { method: "POST", headers: { Host: real, Origin: "https://evil.example", "Content-Type": "application/json" }, body: json })
      assert.equal(crossSite.status, 403, `${label}: a foreign Origin was answered`)

      // A request with no Origin at all is refused on a POST. This is the
      // browser-side guard (the page's own fetch always names the origin);
      // it is not a defence against a local program that read the token out of
      // the opener's argv, which can send any header it likes — the remaining
      // gates there are loopback, the token's entropy and TTL, and the vendor's
      // captcha and SMS code (2026-12-20 review).
      const bare = await pageCall(at, { method: "POST", origin: false, headers: { Host: real, "Content-Type": "application/json" }, body: json })
      assert.equal(bare.status, 403, `${label}: a POST with no Origin was answered`)

      const simple = await pageCall(at, { method: "POST", headers: { Host: real, "Content-Type": "text/plain" }, body: json })
      assert.equal(simple.status, 415, `${label}: a text/plain POST was answered`)

      // and the page's own shape still goes through: the guard is not the answer
      const own = await pageCall(at, { method: "POST", headers: { Host: real, Origin: `http://${real}`, "Content-Type": "application/json" }, body: json })
      assert.equal(own.status, 200, `${label}: the page's own request was refused (${own.status}): ${own.text}`)
    }
  } finally {
    sms.close()
    qr.close()
  }
})

test("the QR sign-in is one method the host can open, and closes with the page", async () => {
  const p = await CodarPlugin()
  const m = p.auth.methods.find((x) => x.label === "科搭OAuth登录")
  assert.ok(m, "the QR method is offered")
  assert.equal(m.type, "oauth")
  assert.match(m.instructions, /扫码/)

  // The vendor's hosts are stubbed; the page's own loopback URLs must reach
  // the page, or the test would answer its own POSTs.
  const realFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init) => {
    const u = String(url)
    if (u.startsWith("http://127.0.0.1:")) return realFetch(u, init)
    calls.push({ url: u, method: String(init?.method ?? "GET").toUpperCase(), body: init?.body ? JSON.parse(init.body) : null })
    if (u.endsWith("/v1/wechat/login/qrcode")) return new Response(JSON.stringify({ code: 200, data: { scene: "s-9", qr_url: "https://mp.weixin.qq.com/cgi-bin/showqrcode?ticket=t-9" } }), { status: 200 })
    return new Response(JSON.stringify({ code: 200, data: { status: "scanned" } }), { status: 200 })
  }
  const ctl = new AbortController()
  let opened
  try {
    // the page's own URLs must reach the page once the vendor is stubbed
    // (opening the page makes no vendor call)
    // (withFetch delegates a loopback request to the fetch above, so the page
    // asks the vendor only when it is asked to)
    opened = await withFetch(
      { "http://127.0.0.1/": (u, init) => realFetch(u, init) },
      async () => m.authorize({}, { signal: ctl.signal }),
    )
    assert.match(opened.url, /^http:\/\/127\.0\.0\.1:\d+\/s\/[0-9a-f]{32}\/$/)
    const html = await (await realFetch(opened.url)).text()
    assert.match(html, /<title>登录科搭 Codar<\/title>/)
    assert.match(html, /手机号登录/, "the other way in is a tab on the same page")
    const qr = await (await realFetch(`${opened.url}qr`, { method: "POST", headers: { "Content-Type": "application/json", Origin: new URL(opened.url).origin }, body: "{}" })).json()
    assert.equal(qr.scene, "s-9")
    assert.equal(qr.qr_url, "https://mp.weixin.qq.com/cgi-bin/showqrcode?ticket=t-9", "the WeChat-hosted code reaches the page")
    const seen = await (await realFetch(`${opened.url}status`, { method: "POST", headers: { "Content-Type": "application/json", Origin: new URL(opened.url).origin }, body: JSON.stringify({ scene: "s-9" }) })).json()
    assert.equal(seen.state, "scanned")
    // the vendor calls are the plugin's, on the vendor's hosts, never the page's
    assert.ok(calls.every((c) => c.url.startsWith("https://api.kuaipaper.com/v1/wechat/login/")))
    // both are POSTs: the vendor's own helper defaults to it, and its qrcode
    // route answers a GET with "Method Not Allowed" (measured 2026-11-11)
    assert.deepEqual(calls.map((c) => c.method), ["POST", "POST"])
  } finally {
    // the sign-in ending (a cancel, or the host giving up) closes the page
    const waiting = opened?.callback?.()
    ctl.abort()
    await waiting?.catch?.(() => {})
    globalThis.fetch = realFetch
  }
  await assert.rejects(realFetch(opened.url), "the listener is closed with the sign-in")
})

test("cancelling the page stops the vendor call it had in flight", async () => {
  // A QR poll is a long call (35 s) and an SMS check can be slow. Closing the
  // listener on a cancel ended the page but left those calls running to their
  // own timeout: the person had walked away and the plugin was still waiting
  // on the vendor. Closing the page now reaches its calls' own signal.
  const realFetch = globalThis.fetch
  const p = await CodarPlugin()
  const m = p.auth.methods.find((x) => x.label === "科搭OAuth登录")
  const ctl = new AbortController()
  let vendorSignal = null
  let polling = null
  // the page is reached through whichever fetch its listener sees: through
  // withFetch while authorize runs, and through the stub below afterwards
  const stub = (u, init) => {
    const s = String(u instanceof Request ? u.url : u)
    if (s.startsWith("http://127.0.0.1/")) return realFetch(u, init)
    if (s.endsWith("/wechat/login/qrcode")) return json({ code: 200, data: { scene: "s-1", qr_url: "https://codar-web.speedai.com/static/qr.png" } })
    if (s.endsWith("/wechat/login/status")) {
      vendorSignal = init.signal
      return new Promise((_, reject) => {
        init.signal?.addEventListener?.("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })))
      })
    }
    return json({ code: 200 })
  }
  const json = (body) => new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } })
  globalThis.fetch = stub
  const opened = await m.authorize({}, { signal: ctl.signal })
  try {
    polling = realFetch(`${opened.url}status`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: new URL(opened.url).origin },
      body: JSON.stringify({ scene: "s-1" }),
    }).catch(() => {})
    for (let i = 0; i < 200 && !vendorSignal; i++) await new Promise((r) => setTimeout(r, 5))
    assert.ok(vendorSignal, "the vendor call started")
    assert.equal(vendorSignal.aborted, false, "and is running")
    ctl.abort()
    await Promise.race([
      polling,
      new Promise((_, reject) => setTimeout(() => reject(new Error("the vendor call outlived the page")), 2000).unref()),
    ])
    assert.equal(vendorSignal.aborted, true, "closing the page aborts the vendor call it started")
  } finally {
    ctl.abort()
    await opened.callback?.().catch?.(() => {})
    globalThis.fetch = realFetch
  }
})

test("an aborted SMS sign-in stops the page and answers nothing", async () => {
  const { startSignIn } = await import("../lib/signinpage.mjs")
  const sms = await startSignIn({ sendCode: async () => {}, verifyCode: async () => ({ token: TOKEN, username: "user_1" }) })
  // Prove the URL answers *before* the abort, and require the refusal's reason
  // after it: a string in assert.rejects' second slot is the assertion's
  // message and validates nothing, so a page handed a dead address — every
  // request refused from the first byte — read as "closed with it"
  // (2026-12-12 review).
  const live = await fetch(sms.url)
  assert.equal(live.status, 200, "the page answers while it is open")
  await live.body?.cancel?.()
  const ctl = new AbortController()
  const waiting = sms.wait(ctl.signal)
  ctl.abort()
  assert.equal(await waiting, null, "an aborted sign-in is no sign-in")
  await assert.rejects(
    fetch(sms.url),
    (e) => /ECONNREFUSED|ECONNRESET|ETIMEDOUT|fetch failed/.test(String(e?.cause?.code ?? e?.code ?? e)),
    "the listener is closed with it",
  )
})

test("the sign-in page is one method the host can open, and it answers the token shape it renews", async () => {
  const p = await CodarPlugin()
  const m = p.auth.methods.find((x) => x.label === "科搭OAuth登录")
  assert.ok(m, "the sign-in page is offered")
  assert.equal(m.type, "oauth", "it opens a page, so it is the host's oauth shape")
  assert.equal(typeof m.authorize, "function")
})

test("an expired token is not sent, and says to sign in", async () => {
  const old = mkToken({ username: "user_1", exp: Math.floor(Date.now() / 1000) - 10 })
  const p = await CodarPlugin()
  await withFetch({}, async (calls) => {
    const r = await p.auth.checkin(async () => ({ type: "api", key: old }))
    assert.equal(r.outcome, "failed")
    assert.match(r.message, /过期/)
    assert.equal(calls.length, 0, "an expired token must not reach the vendor")
  })
})

test("check-in claims, reports the points it added, and reads the balance after", async () => {
  let points = 500
  const p = await CodarPlugin()
  const r = await withFetch(
    {
      "/v1/gettoken": () => {
        // the first read is before the claim, the second after it
        const now = points
        points += 50
        return new Response(JSON.stringify({ code: 200, token: now, agent_token: 1970 }), { status: 200 })
      },
      "/v1/daily-sign": { body: { code: 200, message: "Success" } },
    },
    async (calls) => {
      const out = await p.auth.checkin(auth)
      // two point reads: before and after
      assert.equal(calls.filter((c) => c.url.includes("/v1/gettoken")).length, 2)
      return out
    },
  )
  assert.equal(r.outcome, "claimed")
  assert.equal(r.credit, 50)
  assert.equal(r.message, "Success", "the vendor's own words are what the card says, not a line of ours")
})

test("the free-model campaign is claimed beside the check-in, and said on the card", async () => {
  // The vendor's activities page offers a one-time free-model campaign as a
  // button (packages/web index-*.js: rg posts /api/codar/activities/free-model
  // /claim when the GET said status "available" with an activity_id). The
  // check-in is the plugin's only act on the account, so it claims there.
  const p = await CodarPlugin()
  const r = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
      "/v1/daily-sign": { body: { code: 200, message: "签到成功" } },
      "GET /api/codar/activities/free-model": { body: { code: 200, data: { status: "available", activity_id: 7, free_until: Math.floor(Date.now() / 1000) + 7 * 86400 } } },
      "POST /api/codar/activities/free-model/claim": { body: { code: 200, data: { ok: true } } },
    },
    async (calls) => {
      const out = await p.auth.checkin(auth)
      const claim = calls.filter((c) => c.url.includes("/activities/free-model/claim"))
      assert.equal(claim.length, 1, "the campaign is claimed once")
      assert.equal(claim[0].method, "POST")
      assert.equal(claim[0].url, "https://api.claw.speedai.com/api/codar/activities/free-model/claim", "the campaign lives on the gateway, not the account host")
      return out
    },
  )
  assert.equal(r.outcome, "claimed", "the claim does not change the check-in's outcome")
  assert.match(r.message, /签到成功/, "the vendor's own check-in words stay first")
  assert.match(r.message, /已领取免费模型/, "and the claim is said, or nothing on the card would say it")
})

test("a campaign that is not open is not claimed, and a refusal stays out of the check-in", async () => {
  const p = await CodarPlugin()
  const routes = {
    "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
    "/v1/daily-sign": { body: { code: 200, message: "签到成功" } },
  }
  const closed = await withFetch({ ...routes, "GET /api/codar/activities/free-model": { body: { code: 200, data: { status: "claimed", activity_id: 7 } } } }, async (calls) => {
    const out = await p.auth.checkin(auth)
    assert.equal(calls.filter((c) => c.url.includes("/free-model/claim")).length, 0, "a campaign already claimed is not asked for again")
    return out
  })
  assert.equal(closed.message, "签到成功", "and nothing is appended")

  const refused = await withFetch(
    {
      ...routes,
      "GET /api/codar/activities/free-model": { body: { code: 200, data: { status: "available", activity_id: 7 } } },
      "POST /api/codar/activities/free-model/claim": { status: 500, body: { message: "系统繁忙" } },
    },
    async () => p.auth.checkin(auth),
  )
  assert.equal(refused.outcome, "claimed", "a failed claim never fails the check-in")
  assert.equal(refused.message, "签到成功", "and never rewrites its words")
})

test("a claim the vendor refused is not reported as claimed", async () => {
  // The claim's own answer has to say it landed. A body carrying success:false
  // (flat or wrapped), or a code in words, was read as a claim: the card said
  // 已领取免费模型 over a campaign that was never opened, and the campaign was
  // recorded as done, so no later check-in tried again.
  const p = await CodarPlugin()
  const shapes = [
    ["flat false", { success: false, message: "今日已领取" }],
    ["flat false beside code 200", { code: 200, success: false, message: "系统繁忙" }],
    ["wrapped false", { code: 200, data: { success: false, message: "系统繁忙" } }],
    ["a code in words", { code: "already_claimed" }],
    // A stated 0 — and the null/false/[] that codeOf folds to it — is this
    // endpoint's refusal: freeModelOf says so on the read, and the write read
    // it as a claim, so the card said 已领取免费模型 and latched it against
    // every later check-in (2026-12-12 review).
    ["a zero inside data", { code: 200, data: { code: 0, message: "活动已结束" } }],
    ["a null inside data", { code: 200, data: { code: null } }],
  ]
  for (const [i, [name, answer]] of shapes.entries()) {
    // its own account: the record of claimed campaigns is per account and
    // lives for the process, and a shared one would hide the second write
    const token = mkToken({ username: `user_claim_${i}`, exp: Math.floor(Date.now() / 1000) + 86400 })
    const call = () =>
      withFetch(
        {
          "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
          "/v1/daily-sign": { body: { code: 200, message: "签到成功" } },
          "GET /api/codar/activities/free-model": { body: { code: 200, data: { status: "available", activity_id: 7 } } },
          "POST /api/codar/activities/free-model/claim": { body: answer },
        },
        async (calls) => ({ out: await p.auth.checkin(async () => ({ type: "api", key: token })), writes: calls.filter((c) => c.url.includes("/free-model/claim")).length }),
      )
    const first = await call()
    assert.equal(first.out.outcome, "claimed", `${name}: the check-in itself is untouched`)
    assert.doesNotMatch(first.out.message, /已领取免费模型/, `${name}: a refusal is not a claim`)
    const again = await call()
    assert.equal(again.writes, 1, `${name}: the campaign was not recorded as claimed`)
  }
})

test("a failed check-in never draws the vendor's success word, whatever the status", async () => {
  // The flat 2xx path refuses a failure line that reads as a claim (2026-11-27
  // review). The same body arriving as a 400 or a 429 — a gateway rewriting the
  // status is this code's own documented reason to read the body at all — drew
  // 「签到成功（约 23 小时后可重试）」 over an outcome of failed, and the deep
  // wrapper drew 「签到成功」 too, so the person was told the day landed while
  // magpie had settled it as failed (2026-12-12 review).
  const p = await CodarPlugin()
  const token = mkToken({ username: "user_failed_line", exp: Math.floor(Date.now() / 1000) + 86400 })
  const cases = [
    ["flat 400", 400, { code: 200, message: "签到成功", success: false, data: { retry_after: 82800 } }],
    ["flat 429", 429, { code: 200, message: "签到成功", success: false, data: { retry_after: 82800 } }],
    ["deep 200", 200, { code: 200, message: "签到成功", data: { code: 500, message: "签到成功" } }],
  ]
  for (const [name, status, body] of cases) {
    const r = await withFetch({ "POST /v1/daily-sign": { status, body } }, async () => p.auth.checkin(async () => ({ type: "api", key: token })))
    assert.equal(r.outcome, "failed", `${name}: the outcome is a failure`)
    assert.doesNotMatch(r.message, /成功/, `${name}: the card does not say the day landed`)
    assert.match(r.message, /签到失败/, `${name}: it says what happened`)
  }
  // a genuine refusal keeps the vendor's own words, and the wait it stated
  const own = await withFetch(
    { "POST /v1/daily-sign": { status: 400, body: { code: 200, message: "领取次数已达上限", success: false, data: { retry_after: 3600 } } } },
    async () => p.auth.checkin(async () => ({ type: "api", key: token })),
  )
  assert.equal(own.outcome, "failed", "a refusal is still a failure")
  assert.match(own.message, /领取次数已达上限/, "its own words are kept")
  assert.match(own.message, /小时/, "and the wait it stated is still drawn")
})

test("a second campaign in the same process is claimed, not skipped", async () => {
  // The guard remembers what was claimed so a vendor that keeps answering
  // "available" after a successful claim is not written to on every ask. Its
  // record is per campaign: keyed on the account alone, a campaign the vendor
  // opens later in the same process was never claimed at all.
  const username = "user_second_campaign"
  const token = mkToken({ username, exp: Math.floor(Date.now() / 1000) + 86400 })
  const p = await CodarPlugin()
  const claim = (activityId) =>
    withFetch(
      {
        "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
        "/v1/daily-sign": { body: { code: 200, message: "签到成功" } },
        "GET /api/codar/activities/free-model": { body: { code: 200, data: { status: "available", activity_id: activityId } } },
        "POST /api/codar/activities/free-model/claim": { body: { code: 200, data: { ok: true } } },
      },
      async (calls) => {
        const out = await p.auth.checkin(async () => ({ type: "api", key: token }))
        return { out, writes: calls.filter((c) => c.url.includes("/free-model/claim")).length }
      },
    )

  const first = await claim(101)
  assert.equal(first.writes, 1, "the first campaign is claimed")
  const again = await claim(101)
  assert.equal(again.writes, 0, "the same campaign is not written to twice")
  const second = await claim(202)
  assert.equal(second.writes, 1, "a campaign the vendor opened later is its own campaign")
})

test("a check-in the vendor answers in a shape nobody expected still answers", async () => {
  // The body parses a few hundred lines of the vendor's answer. A shape it did
  // not expect used to throw out of the hook, and the host only logs that: the
  // person saw nothing at all, not even "签到失败" (2026-11-29 review). The
  // broken answer here is a balance read that returns a string where the card
  // reads a number.
  const p = await CodarPlugin()
  const r = await withFetch(
    {
      "/v1/agent/balance": () => {
        throw new TypeError("a shape the body did not expect")
      },
      "/v1/daily-sign/status": () => {
        throw new TypeError("and its neighbour too")
      },
    },
    async () => p.auth.checkin(auth),
  )
  assert.equal(r?.outcome, "failed", `a broken answer became ${JSON.stringify(r)}`)
  assert.ok(typeof r?.message === "string" && r.message.length > 0, "and the person is told something")
})

test("a check-in joined by a renewed credential does not inherit the old one's expiry", async () => {
  // The single-flight entry is keyed by account, and its answer is about the
  // credential it carried. The host can renew the token while that write is
  // open: the second caller then waited for a write it never asked for and was
  // told 登录已过期 about a token that was never sent (2026-12-13 review). One
  // write at a time still holds; an expiry that belongs to someone else's
  // credential is not this caller's answer.
  const p = await CodarPlugin()
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url")
  const mk = (jti) =>
    b64({ alg: "HS256" }) + "." + b64({ username: "user_rotated", exp: Math.floor(Date.now() / 1000) + 86400, jti }) + "." + "x".repeat(32 - jti.length)
  const old = mk("aaaa")
  const live = mk("bbbb")
  assert.notEqual(old, live, "the two credentials differ")
  let posts = 0
  const seen = []
  const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } })
  const realFetch = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    const u = String(url instanceof Request ? url.url : url)
    const headers = url instanceof Request ? url.headers : new Headers(init?.headers ?? {})
    if (!u.includes("daily-sign")) return json({ code: 200 })
    posts += 1
    const auth = String(headers.get("authorization") ?? "")
    seen.push(auth.includes(old) ? "old" : auth.includes(live) ? "live" : "?")
    if (auth.includes(old)) return json({ code: 401, message: "Token has expired" })
    return json({ code: 200, message: "领取成功", data: { points: 10 } })
  }
  try {
    const [a, b] = await Promise.all([
      p.auth.checkin(async () => ({ type: "oauth", access: old })),
      p.auth.checkin(async () => ({ type: "oauth", access: live })),
    ])
    assert.deepEqual(seen, ["old", "live"], "the second caller sent its own credential")
    assert.equal(a.outcome, "failed", "the retired credential's write failed")
    assert.equal(b.outcome, "claimed", "and the live one was not told to sign in again")
  } finally {
    globalThis.fetch = realFetch
  }
})

test("two check-ins at once post the day once, and both are told the same thing", async () => {
  // POST /v1/daily-sign is not idempotent, and the host asks from more than one
  // place (the card and the scheduler, or two host windows). Without a
  // single-flight guard each caller posted, the vendor granted each, and both
  // cards reported the whole balance delta as their own credit — two claims
  // shown for one day, for a number neither attempt earned
  // (2026-11-29 review).
  const p = await CodarPlugin()
  let posts = 0
  let balance = 500
  const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } })
  const paths = {
    "/v1/gettoken": { body: { code: 200, token: 5, agent_token: 0 } },
    // the vendor grants the day, and the balance moves with the write: a
    // second POST would move it twice, which is what this test watches
    "/v1/daily-sign": () => {
      posts += 1
      balance += 100
      return json({ code: 200, message: "签到成功", data: { retry_after: 86400 } })
    },
    "/v1/agent/balance": () => json({ code: 200, data: { points: balance } }),
  }
  const r = await withFetch(paths, async () => {
    const auth = async () => ({ type: "api", key: mkToken({ username: "user_one" }) })
    const [a, b] = await Promise.all([p.auth.checkin(auth), p.auth.checkin(auth)])
    return { a, b }
  })
  assert.equal(posts, 1, "the day was posted twice")
  assert.equal(r.a.outcome, "claimed", `the first answer: ${JSON.stringify(r.a)}`)
  assert.equal(r.b.outcome, r.a.outcome, `the second caller was told something else: ${JSON.stringify(r.b)}`)
  assert.equal(r.b.credit, r.a.credit, "the two answers disagree about the credit")
})

test("two check-ins at once claim one campaign, not two", async () => {
  // The host can ask for the check-in twice at once. The record of what was
  // claimed is only written when the claim answers, so a guard that reads it
  // first and writes later let both calls write: two claims for one campaign,
  // and the second one's refusal overwriting the first one's success. The
  // in-flight promise is what makes the second call wait for the first.
  const p = await CodarPlugin()
  const token = mkToken({ username: "user_concurrent_claim", exp: Math.floor(Date.now() / 1000) + 86400 })
  let claims = 0
  const out = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
      "/v1/daily-sign": { body: { code: 200, message: "签到成功" } },
      "GET /api/codar/activities/free-model": { body: { code: 200, data: { status: "available", activity_id: 99 } } },
      "POST /api/codar/activities/free-model/claim": async () => {
        claims += 1
        await new Promise((r) => setTimeout(r, 60))
        return new Response(JSON.stringify({ code: 200, data: { ok: true } }), { status: 200, headers: { "Content-Type": "application/json" } })
      },
    },
    async () => Promise.all([p.auth.checkin(async () => ({ type: "api", key: token })), p.auth.checkin(async () => ({ type: "api", key: token }))]),
  )
  assert.equal(claims, 1, "the campaign is written once")
  assert.equal(out.length, 2, "and both check-ins answered")
  assert.ok(out.every((r) => r.outcome === "claimed"))
})

test("a campaign read a level in refused is not claimed", async () => {
  // The GET's refusal can sit inside the wrapper (`{code:200, data:{success:
  // false, data:{status:"available"…}}}`). Read as available, the plugin spent
  // the claim write on an answer that had just refused it.
  const p = await CodarPlugin()
  const refusals = [
    { code: 200, data: { success: false, data: { status: "available", activity_id: 11 } } },
    { code: 200, data: { data: { code: "already_claimed" }, status: "available", activity_id: 11 } },
    // One hop past the four the loop used to read: the refusal node still
    // carries the campaign's fields, so a short walk handed them back as an
    // available campaign and the claim write went out anyway.
    { code: 200, data: { code: 200, data: { code: 200, data: { code: 200, data: { code: 500, status: "available", activity_id: 11 } } } } },
    // The deepest node unwrapped() hands back: eight `data` wrappers. Every
    // reader stops at the same node, so a refusal there is a refusal too.
    { code: 200, data: { data: { data: { data: { data: { data: { data: { data: { code: 500, status: "available", activity_id: 11 } } } } } } } } },
  ]
  for (const [i, got] of refusals.entries()) {
    const token = mkToken({ username: `user_campaign_${i}`, exp: Math.floor(Date.now() / 1000) + 86400 })
    await withFetch(
      {
        "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
        "/v1/daily-sign": { body: { code: 200, message: "签到成功" } },
        "GET /api/codar/activities/free-model": { body: got },
        "POST /api/codar/activities/free-model/claim": { body: { code: 200, data: { ok: true } } },
      },
      async (calls) => {
        const out = await p.auth.checkin(async () => ({ type: "api", key: token }))
        assert.equal(calls.filter((c) => c.url.includes("/free-model/claim")).length, 0, `shape ${i}: a refused read is not claimed`)
        assert.equal(out.message, "签到成功", `shape ${i}: and nothing is appended`)
      },
    )
  }
})

test("the claim's sentence leaves the vendor's words room to be cut, not cut short", async () => {
  // The host keeps 300 code points of a check-in message, and the vendor's own
  // words are cut inside that bound. Cutting first and appending the claim
  // afterwards pushed the whole "；已领取免费模型" past the host's cut, so the
  // card never said it.
  const p = await CodarPlugin()
  const long = "签".repeat(500)
  const r = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
      "/v1/daily-sign": { body: { code: 200, message: long } },
      "GET /api/codar/activities/free-model": { body: { code: 200, data: { status: "available", activity_id: 303 } } },
      "POST /api/codar/activities/free-model/claim": { body: { code: 200, data: { ok: true } } },
    },
    async () => p.auth.checkin(auth),
  )
  assert.equal([...r.message].length, 300, "the host's check-in bound still holds")
  assert.match(r.message, /已领取免费模型$/, "and the claim survives at the end of it")
})

test("a check-in that did not land claims nothing", async () => {
  // The campaign claim rides on the check-in; a check-in refused before it
  // settles (an expired sign-in, a vendor refusal) must not start a claim.
  const p = await CodarPlugin()
  const old = mkToken({ username: "user_1", exp: Math.floor(Date.now() / 1000) - 10 })
  const r = await withFetch({}, async (calls) => {
    const out = await p.auth.checkin(async () => ({ type: "api", key: old }))
    assert.equal(calls.length, 0, "nothing is sent, and no claim is attempted")
    return out
  })
  assert.equal(r.outcome, "failed")

  // The other shape of "did not land": the sign-in is good, the check-in goes
  // out, and the vendor refuses it. The campaign is still not read and not
  // written — a claim riding on a refusal would claim a day that is not the
  // person's.
  for (const refusal of [
    { "/v1/daily-sign": { status: 500, body: { message: "系统繁忙" } } },
    { "/v1/daily-sign": { body: { code: 403, message: "账号 API 访问受限" } } },
  ]) {
    const refused = await withFetch(
      { "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } }, ...refusal },
      async (calls) => {
        const out = await p.auth.checkin(auth)
        assert.equal(
          calls.filter((c) => c.url.includes("free-model")).length,
          0,
          `a refused check-in still asked for the campaign: ${calls.map((c) => c.url).join(", ")}`,
        )
        return out
      },
    )
    assert.equal(refused.outcome, "failed", "a refused check-in is a failure")
  }
})

test("already claimed today is `done`, with when to come back", async () => {
  const p = await CodarPlugin()
  const before = Date.now()
  const r = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
      "/v1/daily-sign": { body: { code: 400, message: "24小时内仅可领取一次", data: { retry_after: 3600 } } },
    },
    async () => p.auth.checkin(auth),
  )
  assert.equal(r.outcome, "done")
  assert.match(r.message, /1 小时/)
  // until is magpie 0.1.1795's field: when this answer stops holding. Codar's
  // day is a rolling 24 hours, so it is exactly retry_after from now — said,
  // magpie stops re-asking a done account every 30 minutes before noon.
  assert.ok(r.until >= before + 3600 * 1000 && r.until <= Date.now() + 3600 * 1000, "the answer holds until the vendor's own next claim time")

  const noWait = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
      "/v1/daily-sign": { body: { code: 400, message: "24小时内仅可领取一次" } },
    },
    async () => p.auth.checkin(auth),
  )
  assert.equal(noWait.outcome, "done")
  // A done with no until is settled for the whole day by magpie — and a
  // rolling 24-hour window would then lose the next claim. The floor is
  // "how long this answer is trusted", not an invented claim time.
  assert.ok(noWait.until > Date.now() && noWait.until <= Date.now() + 31 * 60 * 1000, "a vendor that names no time gets a bounded hold, not the whole day")
})

test("a claim the vendor confirmed without a code is a claim, not a failure", async () => {
  // The vendor's own check-in reads the answer through ft alone (app.asar's
  // k0): only a code that is a number other than 200 is a refusal, so an
  // answer that names no code is the claim it says it is. Read as `code ===
  // 200`, one said {"message":"Success","success":true} came back `failed` —
  // and the vendor's activity API already answers without a code today.
  const p = await CodarPlugin()
  const r = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
      "/v1/daily-sign": { body: { message: "Success", success: true } },
    },
    async () => p.auth.checkin(auth),
  )
  assert.equal(r.outcome, "claimed")
  assert.equal(r.credit, 0, "no second balance read means no credit, not a made-up one")

  // The one flag the vendor does use for a refusal is read: success:false is
  // a failure the user should see, not a day magpie then settles.
  const no = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
      "/v1/daily-sign": { body: { message: "系统繁忙", success: false } },
    },
    async () => p.auth.checkin(auth),
  )
  assert.equal(no.outcome, "failed")
  assert.match(no.message, /系统繁忙/)

  // …and it is a sufficient condition: a code:200 body that says success:false
  // is the HTTP layer saying yes and the vendor saying no — "the HTTP layer said yes, the business layer said no" — so the flag decides, not the code. It used to be consulted
  // only when the body named no code at all, so this exact shape was read as
  // a claim (and settled the day in magpie).
  const noWithCode = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
      "/v1/daily-sign": { body: { code: 200, success: false, message: "签到失败，请稍后重试" } },
    },
    async () => p.auth.checkin(auth),
  )
  assert.equal(noWithCode.outcome, "failed", "success:false with a code is a refusal too")
  assert.match(noWithCode.message, /签到失败/)
  assert.equal(noWithCode.credit, undefined, "and no balance is read for a claim that did not happen")

  // A refusal that names neither a code nor a message is still a refusal, and
// the card says so in words. It used to print the vendor's words — a
  // question mark where a code goes, on a card the user cannot act on.
  const noWords = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
      "/v1/daily-sign": { body: { success: false } },
    },
    async () => p.auth.checkin(auth),
  )
  assert.equal(noWords.outcome, "failed")
  assert.equal(noWords.message, "签到失败", "no code stated means no code printed, not a question mark")
})

test("a 200 JSON that says no claim is no claim", async () => {
  // A gateway or WAF that answers 200 with an empty object, a list, or a
  // `{"ok":true}` envelope is not the vendor confirming a claim. Read as a
  // claim, such a body settled the day at zero points and magpie stopped
  // asking; a claim now needs one positive signal — code 200, success true,
  // or the vendor's own success wording — and anything else is a failure the
  // host will retry.
  const p = await CodarPlugin()
  for (const [body, words] of [[{}, ""], [[], ""], [{ ok: true }, ""], [{ data: {} }, ""], [{ message: "系统维护中" }, "系统维护中"]]) {
    const r = await withFetch(
      {
        "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
        "/v1/daily-sign": { body },
      },
      async () => p.auth.checkin(auth),
    )
    assert.equal(r.outcome, "failed", `${JSON.stringify(body)} says nothing about a claim`)
    assert.equal(r.credit, undefined, "and nothing claims points for it")
    if (words) assert.match(r.message, new RegExp(words), "the vendor's own words are what the card says")
    else assert.match(r.message, /签到失败/, "and with no words at all it names the failure itself")
  }
  // a 200 whose words are the vendor's success wording is still a claim
  const said = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
      "/v1/daily-sign": { body: { message: "领取成功" } },
    },
    async () => p.auth.checkin(auth),
  )
  assert.equal(said.outcome, "claimed", "the vendor's own success words are the signal they are")
})

test("an already-claimed answer is read in every spelling the vendor's client reads", async () => {
  // The vendor's client reads an answer's words as the first of message, msg,
  // error, detail — and the same four under `data` (app.asar's vo). Read as
  // `message` alone, an "already claimed" note spelled `msg` or under `data`
  // came out as no text at all, and the card said the check-in failed over a
  // day that was simply already claimed.
  const p = await CodarPlugin()
  const said = [
    { code: 400, message: "24小时内仅可领取一次" },
    { code: 400, msg: "24小时内仅可领取一次" },
    { code: 400, detail: "24小时内仅可领取一次" },
    { code: 400, data: { message: "24小时内仅可领取一次", retry_after: 900 } },
  ]
  for (const body of said) {
    const r = await withFetch(
      {
        "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
        "/v1/daily-sign": { body },
      },
      async () => p.auth.checkin(auth),
    )
    assert.equal(r.outcome, "done", `${JSON.stringify(body)} is "already claimed", not a failure`)
    assert.ok(r.until > Date.now(), "and it still says when to come back")
  }
  // a refusal the vendor spelled under `data` still says what it said
  const busy = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
      "/v1/daily-sign": { body: { code: 500, data: { msg: "系统繁忙" } } },
    },
    async () => p.auth.checkin(auth),
  )
  assert.equal(busy.outcome, "failed")
  assert.match(busy.message, /系统繁忙/, "the vendor's own words, from whichever field it used")

  // a refusal that says nothing at all still names its code
  const mute = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
      "/v1/daily-sign": { body: { code: 503 } },
    },
    async () => p.auth.checkin(auth),
  )
  assert.equal(mute.outcome, "failed")
  assert.match(mute.message, /code 503/)
})

test("a free-model read the vendor refused draws nothing, however it is shaped", async () => {
  // The vendor's own client refuses an answer whose code is a number other
  // than 200 before it reads the list (app.asar's EI calls ft first), so a
  // refusal carrying a data array is not a running activity. Today's activity
  // body has no code at all (only data, message and success), so the gate is
  // silent on it.
  const until = Math.floor(Date.now() / 1000) + 3600
  const p = await CodarPlugin()
  const u = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
      "/v1/daily-sign/status": { body: { code: 200, data: { isSigned: false } } },
      "/api/codar/activities/mine": { body: { code: 500, message: "系统繁忙", data: [{ free_until: until, remaining_quota: null, model_ids: ["a"] }] } },
    },
    async () => p.auth.usage(auth),
  )
  assert.equal(u.error, undefined, "the points still make a card")
  assert.equal(u.windows.filter((w) => w.name.startsWith("免费模型")).length, 0, "a refused read is not an activity")

  // the same list with no code on the answer is the vendor's own shape: drawn
  const ok = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
      "/v1/daily-sign/status": { body: { code: 200, data: { isSigned: false } } },
      "/api/codar/activities/mine": { body: { data: [{ free_until: until, remaining_quota: null, model_ids: ["a"] }], message: "ok", success: true } },
    },
    async () => p.auth.usage(auth),
  )
  assert.equal(ok.windows.filter((w) => w.name.startsWith("免费模型")).length, 1, "a body with no code is read as the vendor sends it")
})

test("an expiry the token spells as a string is an expiry, not something open-ended", () => {
  // The vendor's own client reads exp as a number or as a string that says
  // one (app.asar's Zh: typeof i == "number" ? i : Number(i)). Read as a
  // number alone, a token whose exp came back as "1793334853" was taken for
  // one that never runs out, and the plugin sent it: every endpoint answers
  // 401 and the card says the check-in failed instead of asking to sign in.
  const soon = Math.floor(Date.now() / 1000) + 60
  const stringy = mkToken({ username: "user_1", exp: String(soon) })
  assert.equal(expiresAt(stringy), soon * 1000, "a numeric string is a number")
  assert.ok(expiresAt(mkToken({ username: "user_1", exp: String(soon - 3600) })) < Date.now(), "and one in the past has run out")
  assert.equal(expiresAt(mkToken({ username: "user_1", exp: "later" })), 0, "words are not a time")
  assert.equal(expiresAt(mkToken({ username: "user_1", exp: true })), 0, "nor is a flag: Number(true) is 1, which is 1970")
  assert.equal(expiresAt(mkToken({ username: "user_1" })), 0, "and a token that says nothing says nothing")
})

test("a string expiry in the past is not sent, and asks for a sign-in", async () => {
  const past = mkToken({ username: "user_1", exp: String(Math.floor(Date.now() / 1000) - 60) })
  const p = await CodarPlugin()
  const calls = await withFetch({}, async (c) => {
    const r = await p.auth.checkin(async () => ({ type: "api", key: past }))
    assert.equal(r.outcome, "failed")
    assert.match(r.message, /重新登录/)
    return c
  })
  assert.equal(calls.length, 0, "an expired token must not reach the vendor")

  // an exp that names the epoch is a stated time that has passed, not the
  // "says nothing" reading a bare 0 ms would give it
  const epoch = mkToken({ username: "user_1", exp: 0 })
  const second = await withFetch({}, async (c) => {
    const r = await p.auth.checkin(async () => ({ type: "api", key: epoch }))
    assert.equal(r.outcome, "failed")
    assert.match(r.message, /重新登录/)
    return c
  })
  assert.equal(second.length, 0, "a token that says 1970 has run out")
})

test("a wait the daily window cannot produce gets the trust floor, not a time handed on", async () => {
  // A time handed on has to sit under two ceilings: host.js's checkinOf does
  // new Date(t).toISOString(), which throws RangeError past 8.64e15; and
  // magpie's Go side parses the ISO string with RFC3339's four-digit year, so
  // a "+275760-…" string parses to zero and the time is dropped — "done with
  // no until" then settles the whole day. And a wait has to be one Codar's
  // own day can produce: it rolls 24 hours (measured retry_after ≈ 23 h), so
  // 1e9 seconds is 31 years and magpie would not ask again until 2058. Each
  // of these is not a time this answer can hold on: it gets the same
  // 30-minute trust floor as a vendor that named none.
  const p = await CodarPlugin()
  for (const retry_after of [1e9, 1e13, 1e15, Number.MAX_SAFE_INTEGER, 1e308]) {
    const r = await withFetch(
      {
        "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
        "/v1/daily-sign": { body: { code: 400, message: "24小时内仅可领取一次", data: { retry_after } } },
      },
      async () => p.auth.checkin(auth),
    )
    assert.equal(r.outcome, "done")
    assert.ok(Number.isFinite(r.until), `retry_after ${retry_after} still gives a finite until`)
    const iso = new Date(r.until).toISOString()
    assert.match(iso, /^\d{4}-\d{2}-\d{2}T/, "a four-digit year, as Go's RFC3339 parse needs")
    assert.ok(r.until > Date.now() && r.until <= Date.now() + 31 * 60 * 1000, "the floor, not a day settled for decades")
    assert.doesNotMatch(r.message, /年|2058|11574 天/, "and the card does not repeat the number it cannot use")
  }

  // A wait inside the rolling day is handed on as it is. The row below used to
  // pin six days as "a wait a daily window can name": the day rolls 24 hours
  // (two consecutive answers exactly 24.00 h apart, retry_after measured ≈ 23 h),
  // so a six-day `until` beside 「今天已领」 means magpie does not ask again for six
  // days that each reopen in 24 hours — up to six claims lost, every one of them
  // stated as landed. That is the expensive side, and the ceiling that let it
  // through was a week (2026-12-31 review): it is a day and a bit now.
  const before = Date.now()
  const near = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
      "/v1/daily-sign": { body: { code: 400, message: "24小时内仅可领取一次", data: { retry_after: 23 * 3600 } } },
    },
    async () => p.auth.checkin(auth),
  )
  assert.ok(near.until >= before + 23 * 3600 * 1000 && near.until <= Date.now() + 23 * 3600 * 1000, "23 hours is the window this endpoint states")
  assert.match(near.message, /23 小时后可再领/)
  const weekAgo = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
      "/v1/daily-sign": { body: { code: 400, message: "24小时内仅可领取一次", data: { retry_after: 6 * 24 * 3600 } } },
    },
    async () => p.auth.checkin(auth),
  )
  assert.ok(weekAgo.until > Date.now() && weekAgo.until <= Date.now() + 31 * 60 * 1000, "six days is not: the floor, and the day stays open to asking")
  assert.doesNotMatch(weekAgo.message, /6 天后可再领/, "the card does not promise a wait the schedule will not keep")

  // …and a wait spelled as a JS literal is not a wait the vendor stated. `Number` reads
  // "0x48C20" as 298016 — 3 days 10 hours, a window this endpoint's own answers never produce
  // (measured retry_after ≈ 23 h) — and magpie then holds the day until then; "0b11111111" and
  // "1e5" are the same shape. The balance road has refused these spellings since the same day it
  // found full-width digits; this road read them straight through (2026-12-31 review).
  for (const spelling of ["0x48C20", "0b11111111", "1e5", "Infinity", "1_000", "  -82800  "]) {
    const odd = await withFetch(
      {
        "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
        "/v1/daily-sign": { body: { code: 400, message: "24小时内仅可领取一次", data: { retry_after: spelling } } },
      },
      async () => p.auth.checkin(auth),
    )
    assert.equal(odd.outcome, "done", `${spelling}: the day is still claimed`)
    assert.doesNotMatch(odd.message, /天后可再领|小时后可再领|分钟后可再领/, `${spelling}: no wait is invented out of a JS literal`)
  }
  // full-width digits are the same number written another way: the balance road folds them, and
  // the wait road folds them now instead of reading no wait at all
  const wide = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
      "/v1/daily-sign": { body: { code: 400, message: "24小时内仅可领取一次", data: { retry_after: "８２８００" } } },
    },
    async () => p.auth.checkin(auth),
  )
  assert.match(wide.message, /23 小时后可再领/, "a full-width wait is the wait it says")

  // a vendor number that is not finite at all still yields a usable answer
  const inf = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
      // 1e999 is valid JSON and parses to Infinity: withFetch would re-encode
      // it as null, so the answer is handed over as raw text
      "/v1/daily-sign": () => new Response('{"code":400,"message":"24小时内仅可领取一次","data":{"retry_after":1e999}}', { status: 200, headers: { "Content-Type": "application/json" } }),
    },
    async () => p.auth.checkin(auth),
  )
  assert.equal(inf.outcome, "done")
  assert.match(inf.message, /今天已领/, "no \"Infinity 天\" on the card")
  assert.doesNotMatch(inf.message, /Infinity/)
  assert.ok(Number.isFinite(inf.until), "and a usable until")
})

test("a 401 from the sign-in endpoint is said as an expired sign-in", async () => {
  const p = await CodarPlugin()
  const r = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 1, agent_token: 0 } },
      "/v1/daily-sign": { status: 401, body: { detail: "Not authenticated" } },
    },
    async () => p.auth.checkin(auth),
  )
  assert.equal(r.outcome, "failed")
  assert.match(r.message, /过期/)
})

test("a body we do not recognise fails instead of reading as claimed", async () => {
  const p = await CodarPlugin()
  const r = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 1, agent_token: 0 } },
      "/v1/daily-sign": { body: { code: 500, message: "系统繁忙" } },
    },
    async () => p.auth.checkin(auth),
  )
  assert.equal(r.outcome, "failed")
  assert.match(r.message, /系统繁忙/)
})

test("usage reports both balances and the claim window", async () => {
  const p = await CodarPlugin()
  const u = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 1970 } },
      "/v1/daily-sign/status": { body: { code: 200, data: { isSigned: true, retry_after: 7200 } } },
      "/api/codar/activities/mine": { body: { code: 200, data: [] } },
    },
    async () => p.auth.usage(auth),
  )
  assert.equal(u.user, "user_1")
  assert.match(u.balance, /500/)
  assert.match(u.balance, /1970/)
  const win = u.windows.find((w) => w.name === "每日签到")
  assert.ok(win, "the claim window is there")
  assert.equal(win.used, undefined, "a check-in is not a share of an allowance: no used, so the host shows it as its text")
  assert.equal(win.aside, true, "and it is set aside, which is what makes the host read it as text")
  assert.ok(win.resetsAt > Date.now())
})

test("a status answer the vendor refused draws no claim window", async () => {
  // Three shapes the same card read three ways (2026-12-19 review):
  //  - a stated 0 is this vendor's refusal — the balance readers and the
  //    catalog refuse it — and the row said 「今天已领」;
  //  - `token_invalid` beside the day's own word named a dead sign-in, and
  //    the row said 「今天已领」 (the expiry word list the other readers use
  //    left `token_invalid` out);
  //  - the same words under `detail` are read at all.
  const p = await CodarPlugin()
  const row = async (statusBody) => {
    const u = await withFetch(
      {
        "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
        "/v1/daily-sign/status": { body: statusBody },
        "/api/codar/activities/mine": { body: { code: 200, data: [] } },
      },
      async () => p.auth.usage(auth),
    )
    return u.windows.find((w) => w.name === "每日签到")
  }
  assert.equal((await row({ code: 0, data: { isSigned: true, retry_after: 3600 } })), undefined, "a stated 0 refuses the status answer")
  assert.equal((await row({ code: 200, data: { code: "already_claimed", detail: { code: "token_invalid" }, isSigned: false } })), undefined, "a dead sign-in draws no day")
  assert.equal((await row({ code: 200, data: { code: "already_claimed", error: { code: "token_expired" }, isSigned: false } })), undefined, "and so does an expired one")
  // a healthy answer still draws the row
  const ok = await row({ code: 200, data: { isSigned: true, retry_after: 3600 } })
  assert.ok(ok, "the healthy status answer still draws the row")
  assert.match(ok.display, /^今天已领/)
})

test("the day row follows the vendor's boolean while the check-in reads the prose", async () => {
  // Two readers of one body, and the split is the recorded reading rather than a defect: the status
  // road reads a node's codes and the unconditional outcome words, so the condition prose cannot mute
  // a day the vendor stated with its own boolean (AGENTS.md, "Whether the status road should read the
  // state tier"). Pinned so the next reader does not file it as a bug — and so the *shape* of that
  // silence is pinned with it: the prose is muted both ways, and with no boolean in the body there is
  // no row to correct anything (2026-12-31 review, 93 sentences and 93 absent rows).
  const p = await CodarPlugin()
  const claim = "限流已解除，阈值已触发"
  assert.ok(refusalSaid(claim), "the check-in's own reader calls these words a refusal")
  const row = async (statusBody) => {
    const u = await withFetch(
      {
        "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
        "/v1/daily-sign/status": { body: statusBody },
        "/api/codar/activities/mine": { body: { code: 200, data: [] } },
      },
      async () => p.auth.usage(auth),
    )
    return u.windows.find((w) => w.name === "每日签到")
  }
  assert.match(
    (await row({ code: 200, data: { isSigned: true, retry_after: 3600 }, message: claim })).display,
    /^今天已领/,
    "the row keeps the vendor's own boolean",
  )
  assert.match(
    (await row({ code: 200, data: { isSigned: false, retry_after: 3600 }, message: claim })).display,
    /^今天还没领/,
    "and the same prose does not push a false one the other way",
  )
  assert.equal(
    await row({ code: 200, data: { retry_after: 3600 }, message: claim }),
    undefined,
    "with no boolean there is no row, so prose cannot invent a claimed day",
  )
})

test("a balance that cannot be read fails the read, it does not become 0", async () => {
  const p = await CodarPlugin()
  const u = await withFetch({ "/v1/gettoken": { status: 500, body: { detail: "boom" } } }, async () => p.auth.usage(auth))
  assert.ok(u.error, "an unreadable balance is an error, not an empty card")
  // A 200 that says the quota ran out is the same question as the 500 above: the
  // check-in's reader calls these bodies a refusal and this one drew a wallet from
  // them — 「0 点」 on a funded account, which is the reading this test exists to
  // keep out (2026-12-31 review). The code word shoved into a sentence
  // (`msg:"quota_exceeded"`) is the same shape, so the road opens its joins.
  for (const [label, body] of [
    ["an underscore code in msg", { code: 200, msg: "quota_exceeded", token: 0 }],
    ["a plain sentence", { code: 200, message: "配额已耗尽", token: 5 }],
    ["a rate limit in words", { code: 200, message: "rate limit reached", token: 9 }],
    ["an insufficient quota", { code: 200, message: "insufficient_quota", token: 12 }],
  ]) {
    const r = await withFetch({ "/v1/gettoken": { body } }, async () => p.auth.usage(auth))
    assert.ok(r.error, `${label}: a refusal sentence is not a balance`)
    assert.equal((r.windows ?? []).find((w) => w.name === "点数余额"), undefined, `${label}: and no number is drawn`)
  }
  // the second balance road answers the same way, or one card line refuses while
  // the other counts
  const agent = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 40 } },
      "/v1/agent/balance": { body: { code: 200, message: "quota exhausted", balance: 7 } },
    },
    async () => p.auth.usage(auth),
  )
  assert.equal(agent.balance, "40 点 可用", "the agent refusal costs the agent figure alone")
  // and a success sentence that carries a state word the clause disclaims still
  // reads its number: widening the prose gate must not eat a working balance
  for (const [label, message] of [
    ["a denial beside the figure", "查询成功，未触发任何限流"],
    ["a measure beside the figure", "查询成功，错误率 0%"],
    ["the day stated", "今日已签到"],
  ]) {
    const ok = await withFetch({ "/v1/gettoken": { body: { code: 200, message, token: 1000 } } }, async () => p.auth.usage(auth))
    assert.equal(ok.windows?.find((w) => w.name === "点数余额")?.balance, 1000, `${label}: still a wallet`)
  }
  // a full-width figure is the same number spelled in the other digit set; a JS
  // literal is a number the vendor never stated (2026-12-31 review — one road
  // threw on the first and the other answered null, and the second read 0x10 as 16)
  const fw = await withFetch({ "/v1/gettoken": { body: { code: 200, token: "１０００", agent_token: "５" } } }, async () => p.auth.usage(auth))
  assert.equal(fw.windows?.find((w) => w.name === "点数余额")?.balance, 1000, "full-width digits fold")
  const hx = await withFetch({ "/v1/gettoken": { body: { code: 200, token: "0x10" } } }, async () => p.auth.usage(auth))
  assert.ok(hx.error, "a hex spelling is not a balance")
  assert.equal(hx.windows?.find((w) => w.name === "点数余额"), undefined, "and it is not drawn as 16")
  // the bare-word asymmetry AGENTS.md documents: a healthy English figure that *names* `quota`
  // refuses, while 「the cap is 100 requests」 lands. `quota` is the word this vendor uses for the
  // thing (its own codes are `insufficient_quota`), `cap` had to be kept out of the state tier for
  // exactly that informational shape — so the two are not the same question, and the split is
  // pinned on both ends rather than smoothed (2026-12-31 review; no live body of the healthy
  // English form has been seen, which is why it is pinned as measured, not as correct).
  const bare = await withFetch(
    { "/v1/gettoken": { body: { code: 200, message: "remaining quota: 50", token: 1000 } } },
    async () => p.auth.usage(auth),
  )
  assert.match(bare.error ?? "", /quota/, "naming quota in prose is read as a refusal")
  assert.equal(bare.windows?.find((w) => w.name === "点数余额"), undefined, "and the figure is not invented")
  const capFigure = await withFetch(
    { "/v1/gettoken": { body: { code: 200, message: "the cap is 100 requests", token: 1000 } } },
    async () => p.auth.usage(auth),
  )
  assert.equal(capFigure.windows?.find((w) => w.name === "点数余额")?.balance, 1000, "while a cap sentence keeps the figure")
})

test("the claim row reads the vendor client's own spellings", async () => {
  // The vendor's client (app.asar's um) reads the state as the boolean data
  // itself or from any of four field names, each only as a real boolean. A
// rename its client still handles must not turn a claimed day into the vendor's words.
  const p = await CodarPlugin()
  const row = async (statusData) => {
    const u = await withFetch(
      {
        "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
        "/v1/daily-sign/status": { body: { code: 200, data: statusData } },
        "/api/codar/activities/mine": { body: { code: 200, data: [] } },
      },
      async () => p.auth.usage(auth),
    )
    return u.windows.find((w) => w.name === "每日签到")
  }
  assert.equal((await row({ signed: true })).display, "今天已领", "the client's `signed`")
  assert.equal((await row({ hasSigned: true })).display, "今天已领", "and `hasSigned`")
  assert.equal((await row({ has_signed: true })).display, "今天已领", "and `has_signed`")
  assert.equal((await row(true)).display, "今天已领", "a boolean answer is the state itself")
  assert.equal((await row(false)).display, "今天还没领，现在可以领")
  assert.equal((await row({ isSigned: "true" })).display, "今天还没领，现在可以领", "a string is not a boolean: Boolean(\"false\") is true")
  // the shapes the client does not read are no state at all: a string is
// truthy and an array is an object, so a looser test drew the vendor's words over
  // data the vendor never meant as a state
  for (const data of ["yes", [true], 1]) {
    assert.equal(await row(data), undefined, `data ${JSON.stringify(data)} is not a claim state`)
  }
  // an object that names no state field says nothing about the day: drawing
// the vendor's words over it offered a claim the account may not have
  assert.equal(await row({}), undefined, "an empty object names no state")
  assert.equal(await row({ retry_after: 60 }), undefined, "nor does one that only says when the next window opens")
  assert.equal((await row({ isSigned: "false", retry_after: 60 })).display, "今天还没领，1 分钟后可以领", "but a named field read strictly still draws the row")
})

test("the balances are read by the vendor client's own names", async () => {
  // app.asar's am reads general points by token/remaining_points/points/
  // balance and agent points by agent_token/agentToken/agent_points/
  // agentPoints; a rename its client still handles must not fail the card.
  const p = await CodarPlugin()
  const read = async (body) =>
    withFetch(
      {
        "/v1/gettoken": { body: { code: 200, ...body } },
        "/v1/daily-sign/status": { body: { code: 200, data: { isSigned: true } } },
        "/api/codar/activities/mine": { body: { code: 200, data: [] } },
      },
      async () => p.auth.usage(auth),
    )
  assert.match((await read({ remaining_points: 500 })).balance, /500 点/)
  assert.match((await read({ points: 500 })).balance, /500 点/)
  assert.match((await read({ balance: 500 })).balance, /500 点/)
  assert.match((await read({ agentToken: 7 })).balance, /Agent 7 点/)
  assert.match((await read({ agent_points: 7 })).balance, /Agent 7 点/)
  assert.match((await read({ agentPoints: 7 })).balance, /Agent 7 点/)
})

test("a negative reading is not a balance", async () => {
  // The host clamps a wallet reading to 0, so passing a negative on would put
// the vendor's words on the card beside a routing figure of 0 — two answers, neither
  // true. Nothing usable left is an error, as with any other unreadable read.
  const p = await CodarPlugin()
  const read = async (body) =>
    withFetch(
      {
        "/v1/gettoken": { body: { code: 200, ...body } },
        "/v1/daily-sign/status": { body: { code: 200, data: { isSigned: true } } },
        "/api/codar/activities/mine": { body: { code: 200, data: [] } },
      },
      async () => p.auth.usage(auth),
    )
  const neg = await read({ token: -5, agent_token: 3 })
  assert.equal(neg.windows.find((w) => w.name === "点数余额"), undefined, "a negative is not a balance")
  assert.doesNotMatch(neg.balance, /-5/)
  assert.match(neg.balance, /Agent 3 点/)

  const none = await read({ token: -5, agent_token: -1 })
  assert.match(none.error, /没有返回余额/, "nothing usable is an error, not a made-up 0")
})

test("a claim row's wait past the daily window carries no time", async () => {
  // The same week ceiling the check-in holds to: 1e9 seconds is 31 years, a
  // next-claim time the rolling 24-hour window cannot produce.
  const p = await CodarPlugin()
  const u = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
      "/v1/daily-sign/status": { body: { code: 200, data: { isSigned: true, retry_after: 1e9 } } },
      "/api/codar/activities/mine": { body: { code: 200, data: [] } },
    },
    async () => p.auth.usage(auth),
  )
  const win = u.windows.find((w) => w.name === "每日签到")
  assert.ok(win, "the row is still there")
  assert.equal("resetsAt" in win, false, "and carries no time it cannot use")
  assert.equal(win.display, "今天已领")
})

test("a token the vendor turns away is an error on the card, not an empty one", async () => {
  // The account API refuses with HTTP 200 and a body code (measured
  // 2026-10-27: {"code":401,"message":"Invalid token"} from /v1/gettoken).
  // Read as "two fields we cannot see", the card came out blank with no
  // error and no expired mark, while the same token's check-in said to sign
  // in again.
  const p = await CodarPlugin()
  const u = await withFetch(
    {
      "/v1/gettoken": { body: { code: 401, message: "Invalid token" } },
      "/v1/daily-sign/status": { body: { code: 401, message: "Invalid token" } },
      "/api/codar/activities/mine": { status: 401, body: { detail: "Invalid or expired token" } },
    },
    async () => p.auth.usage(auth),
  )
  assert.match(u.error, /登录已过期/, "a refused token is said in words, not left as a blank card")
  assert.equal(u.signIn, "expired", "and marks the sign-in for magpie")

  const busy = await withFetch(
    { "/v1/gettoken": { body: { code: 500, message: "系统繁忙" } } },
    async () => p.auth.usage(auth),
  )
  assert.match(busy.error, /系统繁忙/, "another body code is its own error, not an empty card")
  assert.equal(busy.signIn, "", "and is not mistaken for an expired sign-in")

  // The vendor's words are read the way its client reads them (vo): any of
  // message/msg/error/detail, or the same four under `data`. Read as
  // `message` alone, a refusal spelled `msg` came back as a bare code.
  const spelled = await withFetch(
    { "/v1/gettoken": { body: { code: 500, msg: "点数服务繁忙" } } },
    async () => p.auth.usage(auth),
  )
  assert.match(spelled.error, /点数服务繁忙/, "a msg-spelled refusal keeps its words")
  const wrapped = await withFetch(
    { "/v1/gettoken": { body: { code: 500, data: { message: "点数服务繁忙" } } } },
    async () => p.auth.usage(auth),
  )
  assert.match(wrapped.error, /点数服务繁忙/, "and so does one under data")
})

test("the claim window is on the card the moment it opens", async () => {
  // The card only drew the window while retry_after > 0, so at the moment
  // the wait ran out the row vanished — exactly when it should say it can
  // be claimed now.
  const p = await CodarPlugin()
  const u = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
      "/v1/daily-sign/status": { body: { code: 200, data: { isSigned: false, retry_after: 0 } } },
      "/api/codar/activities/mine": { body: { code: 200, data: [] } },
    },
    async () => p.auth.usage(auth),
  )
  const win = u.windows.find((w) => w.name === "每日签到")
  assert.ok(win, "the window is still on the card when the wait is over")
  assert.equal(win.used, undefined)
  assert.match(win.display, /现在可以领/)

  const bad = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 1, agent_token: 0 } },
      "/v1/daily-sign/status": { body: { code: 401, message: "Invalid token" } },
      "/api/codar/activities/mine": { body: { code: 200, data: [] } },
    },
    async () => p.auth.usage(auth),
  )
  assert.equal(bad.windows.find((w) => w.name === "每日签到"), undefined, "a status body we cannot read is no claim window")
})

test("activities that are still running become windows; a failed read does not sink the card", async () => {
  const until = Math.floor(Date.now() / 1000) + 3600
  const p = await CodarPlugin()
  const u = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
      "/v1/daily-sign/status": { body: { code: 200, data: { isSigned: false, retry_after: 60 } } },
      "/api/codar/activities/mine": {
        body: {
          code: 200,
          data: [
            { status: "active", free_until: until, remaining_quota: null, user_quota_limit: null, model_ids: ["a", "b"] },
            { status: "active", free_until: until - 7200, remaining_quota: 10, user_quota_limit: 100, model_ids: ["c"] },
          ],
        },
      },
    },
    async () => p.auth.usage(auth),
  )
  const free = u.windows.filter((w) => w.name.startsWith("免费模型"))
  assert.equal(free.length, 1, "only the one still running")
  assert.equal(free[0].resetsAt, until * 1000, "ms, as magpie's when() reads a number past 1e11")
  assert.equal(free[0].aside, true, "using the activity up does not stop the account")
  assert.match(free[0].name, /a、b/, "the window names the activity's own models")
  // The window must not carry `models`: it is aside, so routing never reads
  // it and the GUI has no field for it — while any window with `models` keeps
  // the whole card out of quotas.json (quota_last.go keepLast).
  assert.equal(free[0].models, undefined, "no models on the window: it would cost the card its last reading on disk")
  assert.equal(free[0].used, undefined, "an unlimited activity has no share to tell: the host reads used: 0 as a share of 0%, not as 'not said'")
  assert.equal(free[0].amount, undefined, "and no invented count")

  const capped = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
      "/v1/daily-sign/status": { body: { code: 200, data: { isSigned: false, retry_after: 60 } } },
      "/api/codar/activities/mine": {
        body: { code: 200, data: [{ status: "active", free_until: until, remaining_quota: 25, user_quota_limit: 100, model_ids: ["c"] }] },
      },
    },
    async () => p.auth.usage(auth),
  )
  const one = capped.windows.find((w) => w.name.startsWith("免费模型"))
  assert.equal(one.used, 75, "amount is what is used of the limit: 100 given, 25 left")
  assert.equal(one.amount, 75, "amount of limit used")
  assert.equal(one.limit, 100, "the activity's own total")

  const u2 = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
      "/v1/daily-sign/status": { status: 500, body: { detail: "boom" } },
      "/api/codar/activities/mine": { status: 500, body: { detail: "boom" } },
    },
    async () => p.auth.usage(auth),
  )
  assert.equal(u2.error, undefined, "the extra reads failing must not sink the balance")
  assert.match(u2.balance, /500/)
})

test("a free activity is drawn by the vendor app's own rule, and no other", async () => {
  // The desktop app decides with free_until and remaining_quota alone (its
  // own filter, read out of app.asar): a status it does not read decides
  // nothing, while a quota it does read that says "spent" means these
  // models are not free anymore.
  const now = Math.floor(Date.now() / 1000)
  const p = await CodarPlugin()
  const u = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
      "/v1/daily-sign/status": { body: { code: 200, data: { isSigned: true, retry_after: 60 } } },
      "/api/codar/activities/mine": {
        body: {
          code: 200,
          data: [
            { status: "ended", free_until: now + 3600, remaining_quota: null, model_ids: ["a"] },
            { status: "active", free_until: now - 3600, remaining_quota: null, model_ids: ["b"] },
            { status: "active", free_until: now + 3600, remaining_quota: 0, model_ids: ["c"] },
            { status: "active", free_until: now + 3600, remaining_quota: null, model_ids: ["d"] },
          ],
        },
      },
    },
    async () => p.auth.usage(auth),
  )
  const free = u.windows.filter((w) => w.name.startsWith("免费模型"))
  assert.equal(free.length, 2, "the ended one and the spent one are not drawn")
  assert.ok(free.some((w) => w.name.includes("a")), "a status the app doesn't read does not hide a running activity")
  assert.ok(free.some((w) => w.name.includes("d")))
})

test("the usage reads go out together, and a dead balance still reads the rest", async () => {
  // The card waits for the slowest read, not for four in a row. All four are
  // launched before any is awaited: a points read that fails must not stop the
  // others from having been asked, and they must overlap in flight (inFlight
  // reaches 4) rather than run one after another.
  //
  // The second balance read is part of that batch, not a fallback behind it:
  // the vendor's own client asks the two balances together (app.asar's S0 is
  // an allSettled over /v1/gettoken, /v1/agent/balance and /api/user/self),
  // and a read that only ever starts after the first one settles makes the
  // hook's worst case two timeouts, which is what magpie's 20-second deadline
  // has no room for (the host runs fresh() and a cold infoOf() before it).
  const p = await CodarPlugin()
  const seen = []
  let inFlight = 0
  let most = 0
  const real = globalThis.fetch
  globalThis.fetch = async (url) => {
    seen.push(String(url))
    inFlight++
    most = Math.max(most, inFlight)
    // all of them must be in before any answer goes out; a serial run would
    // hold each of these until the timeout
    await new Promise((ok) => setTimeout(ok, 15))
    inFlight--
    if (String(url).includes("/v1/gettoken")) return new Response(JSON.stringify({ detail: "boom" }), { status: 500 })
    if (String(url).includes("/v1/agent/balance")) return new Response(JSON.stringify({ detail: "boom" }), { status: 500 })
    if (String(url).includes("/v1/daily-sign/status")) return new Response(JSON.stringify({ code: 200, data: { isSigned: true, retry_after: 60 } }), { status: 200 })
    return new Response(JSON.stringify({ code: 200, data: [] }), { status: 200 })
  }
  try {
    const u = await p.auth.usage(auth)
    assert.ok(u.error, "both balance reads failing is the card's error")
    assert.equal(seen.length, 4, "the two balance reads, the status and the activity list")
    assert.equal(most, 4, "all four overlapped in flight, not one after another")
  } finally {
    globalThis.fetch = real
  }
})

test("the models hook replaces the list with the vendor's, and falls back to it", async () => {
  const p = await CodarPlugin()
  // the host hands the hook the whole provider; the list is provider.models,
  // and the host reads the answer as the list itself (host.js info()).
  const given = { id: "codar", name: "科搭 Codar", api: "https://api.claw.speedai.com/v1", models: { "deepseek-v4.1-flash": modelOf({ id: "deepseek-v4.1-flash", context: 1000000 }) } }

  const fresh = await withFetch(
    {
      "/v1/codar/models": {
        body: {
          catalog: {
            data: [
              { id: "new-model", display_name: "New", context_window: 2000, input_modalities: ["text"], output_modalities: ["text"], protocol: { type: "openai_chat_completions" } },
            ],
          },
        },
      },
    },
    async () => p.provider.models(given, { auth: await auth() }),
  )
  assert.deepEqual(Object.keys(fresh), ["new-model"])

  const fell = await withFetch({ "/v1/codar/models": { status: 500, body: { detail: "boom" } } }, async () =>
    p.provider.models(given, { auth: await auth() }),
  )
  assert.deepEqual(Object.keys(fell), ["deepseek-v4.1-flash"], "the list it was given is kept")
  assert.equal(fell[Symbol.for("magpie.fellBack")], true, "and says the vendor was not reached")
})

test("a replacement token for the same account does not reuse the old catalog", async () => {
  // The cache was keyed on the account name, so a token the vendor had already
  // stopped accepting kept answering the model list for five minutes and the
  // availability check that failing read performs never ran (2026-11-27
  // review). The key is the credential's generation.
  const p = await CodarPlugin()
  const given = { id: "codar", models: {} }
  // the same account AND the same exp: a key built from the name and the
  // expiry alone passed this test before, because the two fixtures differed in
  // both (2026-11-28 review). Only the credential's own bytes differ here.
  const exp = Math.floor(Date.now() / 1000) + 3600
  const one = mkToken({ username: "user_c", exp, n: 1 })
  const two = mkToken({ username: "user_c", exp, n: 2 })
  let reads = 0
  let only = one
  const real = globalThis.fetch
  testables.nativeFetch = null
  globalThis.fetch = async (url, init) => {
    reads++
    const sent = String(new Headers(init?.headers).get("authorization") ?? "")
    if (!sent.includes(only)) return new Response(JSON.stringify({ detail: "invalid token" }), { status: 401 })
    void url
    return new Response(
      JSON.stringify({ data: [{ id: "model-for-" + (only === one ? "one" : "two"), display_name: "M", context_window: 2000, input_modalities: ["text"], output_modalities: ["text"], protocol: { type: "openai_chat_completions" } }] }),
      { status: 200, headers: { "content-type": "application/json" } },
    )
  }
  try {
    const authOne = async () => ({ type: "oauth", access: one, refresh: one, expires: expiresAt(one) })
    const authTwo = async () => ({ type: "oauth", access: two, refresh: two, expires: expiresAt(two) })
    const first = await p.provider.models(given, { auth: await authOne() })
    assert.ok("model-for-one" in first, "the first token's catalog was not read")
    only = two
    const second = await p.provider.models(given, { auth: await authTwo() })
    assert.ok("model-for-two" in second, "a replacement token reused the old catalog and skipped its own read")
    assert.equal(reads, 2, "the replacement credential was read once")
  } finally {
    globalThis.fetch = real
  }
})

test("the vendor's catalog is read once per account, not once per render", async () => {
  // The host calls the models hook whenever it draws the provider list, and
  // each call was a round trip to the vendor. A model is added to the catalog
  // every few weeks; five minutes of staleness is cheaper than a picker that
  // waits on the network every time it opens.
  const p = await CodarPlugin()
  const given = {
    id: "codar",
    models: {
      "mine": modelOf({ id: "mine" }),
      // an edit to a model the vendor still lists: name, a limit and the wire
      // protocol the person set must survive the live read (README's promise)
      "new-model": { name: "我的名字", limit: { output: 1234 }, provider: { npm: "user-wire" } },
    },
  }
  let reads = 0
  const body = { catalog: { data: [{ id: "new-model", display_name: "New", context_window: 2000, input_modalities: ["text"], output_modalities: ["text"], protocol: { type: "openai_chat_completions" } }] } }
  const real = globalThis.fetch
  testables.nativeFetch = null
  globalThis.fetch = async (url) => {
    reads++
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } })
  }
  try {
    const a = await p.provider.models(given, { auth: await auth() })
    const b = await p.provider.models(given, { auth: await auth() })
    assert.equal(reads, 1, `the catalog was read ${reads} times for two renders`)
    // the host's explicit refresh bypasses the held read (2026-12-20 review)
    const c = await p.provider.models(given, { auth: await auth(), refresh: true })
    assert.equal(reads, 2, `a forced refresh answered from the cache: ${reads} reads`)
    assert.equal(c["new-model"]?.name, "我的名字", "the user's name survived the forced read")
    assert.equal(c["new-model"]?.limit?.output, 1234, "the user's limit survived the forced read")
    assert.equal(c["new-model"]?.provider?.npm, "user-wire", "the user's wire protocol survived the forced read")
    assert.equal(a["new-model"]?.name, "我的名字", "the cached render kept the user's name too")
    assert.equal(b["new-model"]?.limit?.output, 1234, "the second render kept the user's limit")
    // the vendor's entry arrives and the user's own survives, as on every other
    // road through this hook
    assert.deepEqual(Object.keys(a ?? {}).sort(), ["mine", "new-model"], "the first render did not use the vendor's answer")
    assert.deepEqual(Object.keys(b ?? {}).sort(), ["mine", "new-model"], "the cached render answered differently")
  } finally {
    globalThis.fetch = real
  }
})

test("two catalog renders that miss the same account share one read", async () => {
  // The host draws the provider list from more than one place, and two
  // concurrent calls used to send the vendor two identical catalog reads.
  // A caller with its own signal stays separate: its cancel is its own
  // (2026-12-21 review).
  const p = await CodarPlugin()
  const given = { id: "codar", models: {} }
  let release = null
  const body = { catalog: { data: [{ id: "solo", display_name: "Solo", protocol: { type: "openai_chat_completions" } }] } }
  await withFetch(
    {
      "/v1/codar/models": () =>
        new Promise((resolve) => {
          release = () => resolve(new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } }))
        }),
    },
    async (calls) => {
      const first = p.provider.models(given, { auth: await auth() })
      const second = p.provider.models(given, { auth: await auth() })
      assert.ok(release, "the first read reached the vendor")
      release()
      await Promise.all([first, second])
      assert.equal(calls.filter((c) => c.url.includes("/v1/codar/models")).length, 1, "one read for two concurrent renders")
    },
  )
})

test("a live read keeps the vendor's fields and only the user's edits", async () => {
  // The host hands this hook the config hook's own table, which is every
  // embedded catalog model, not a small user table. Merging the whole entry
  // let the embedded record beat the vendor's live answer for every id it
  // knew — a rename, a limit raise or a wire change never reached magpie
  // (2026-12-20 review). Only the leaves the person changed may win.
  const p = await CodarPlugin()
  const config = await p.config({})
  const models = config.provider.codar.models
  models.auto = { ...models.auto, name: "我的 auto" }
  const live = await withFetch(
    {
      "/v1/codar/models": {
        body: {
          catalog: {
            data: [
              {
                id: "auto",
                display_name: "Auto live",
                context_window: 1234567,
                protocol: { type: "anthropic_messages" },
                rate_badge: "0.45x",
              },
            ],
          },
        },
      },
    },
    async () => p.provider.models({ id: "codar", models }, { auth: await auth() }),
  )
  assert.equal(live.auto?.name, "我的 auto", "the user's edit was lost")
  assert.equal(live.auto?.limit?.context, 1234567, `the embedded context window beat the vendor's: ${live.auto?.limit?.context}`)
  assert.equal(live.auto?.provider?.npm, "@ai-sdk/anthropic", "the embedded wire protocol beat the vendor's")
  assert.equal(live.auto?.rate, 0.45, "the vendor's live rate was lost")
})

test("the live list keeps models the user added, and follows the vendor for its own", async () => {
  // The config hook keeps entries the user added to the provider; the live
  // refresh used to replace the whole list, dropping them while signed in.
  const p = await CodarPlugin()
  const given = {
    id: "codar",
    models: {
      [LISTED_ID]: modelOf({ id: LISTED_ID }),
      "my-model": { name: "自建", api: { id: "my-model", url: "https://api.claw.speedai.com/v1", npm: "@ai-sdk/openai-compatible" } },
    },
  }
  const fresh = await withFetch(
    {
      "/v1/codar/models": {
        body: { catalog: { data: [{ id: "new-model", display_name: "New", protocol: { type: "openai_chat_completions" } }] } },
      },
    },
    async () => p.provider.models(given, { auth: await auth() }),
  )
  assert.deepEqual(Object.keys(fresh).sort(), ["my-model", "new-model"], "the vendor's list plus the user's own entry")
  assert.equal(fresh[LISTED_ID], undefined, "a model the vendor dropped is gone")
})

test("each credential generation gets its own catalog read", async () => {
  // The hold is keyed by the credential, not the account name: a replacement
  // token may no longer be accepted by the vendor, and a hold keyed on the
  // name alone would skip that check. The map that holds them is bounded (see
  // MAX_HELD_CATALOGS), so forty generations must not mean forty retained
  // lists — what this pins is that each generation really asks.
  const p = await CodarPlugin()
  const given = { id: "codar", models: { [LISTED_ID]: modelOf({ id: LISTED_ID }) } }
  let reads = 0
  await withFetch(
    {
      "/v1/codar/models": () => {
        reads += 1
        return new Response(JSON.stringify({ catalog: { data: [{ id: "new-model", display_name: "New", protocol: { type: "openai_chat_completions" } }] } }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })
      },
    },
    async () => {
      for (let i = 0; i < 40; i += 1) {
        const key = mkToken({ username: `user_${i}`, exp: Math.floor(Date.now() / 1000) + 86400 })
        await p.provider.models(given, { auth: { type: "api", key } })
      }
    },
  )
  assert.equal(reads, 40, "a new credential read the vendor instead of a held list")
})
test("the live hook keeps the base the user set, model by model", async () => {
  // magpie picks a model's base as firstOf(o.BaseURL, m.URL, pp.API, …) — a
  // URL written on the model wins over the provider's. The list used to carry
  // the vendor's gateway on every model, so a provider pointed at the user's
  // own proxy went through the vendor the moment a live refresh succeeded;
  // the proxy held only while the config list was the one in use.
  const p = await CodarPlugin()
  const given = {
    id: "codar",
    api: "https://proxy.example/v1",
    models: { "deepseek-v4.1-flash": modelOf({ id: "deepseek-v4.1-flash" }, "https://only-this-one.example") },
  }
  const fresh = await withFetch(
    {
      "/v1/codar/models": {
        body: {
          catalog: {
            data: [
              { id: "deepseek-v4.1-flash", protocol: { type: "openai_chat_completions" } },
              { id: "new-model", protocol: { type: "openai_chat_completions" } },
            ],
          },
        },
      },
    },
    async () => p.provider.models(given, { auth: await auth() }),
  )
  assert.equal(fresh["deepseek-v4.1-flash"].api.url, "https://only-this-one.example", "a model's own base wins over the provider's")
  assert.equal(fresh["new-model"].api.url, "https://proxy.example", "one without takes the provider's, not the vendor's")
  const bare = await withFetch(
    { "/v1/codar/models": { body: { catalog: { data: [{ id: "solo", protocol: { type: "openai_chat_completions" } }] } } } },
    async () => p.provider.models({ id: "codar", models: {} }, { auth: await auth() }),
  )
  assert.equal(bare["solo"].api.url, "https://api.claw.speedai.com", "with nothing set anywhere, the vendor's gateway")
})

test("a loader with an expired token answers no credential at all", async () => {
  // `{}` is the documented "no credential" answer (the code comment and the
  // README's fallback note), and the expired-token branch that returns it had
  // no test: a change that handed back a token past its own exp would put a
  // dead key on every chat request (2026-11-29 review).
  const p = await CodarPlugin()
  const dead = mkToken({ username: "user_1", exp: Math.floor(Date.now() / 1000) - 60 })
  const got = await p.auth.loader(async () => ({ type: "api", key: dead }))
  assert.deepEqual(got, {}, "an expired token is not a credential")
  const none = await p.auth.loader(async () => ({ type: "api", key: "" }))
  assert.deepEqual(none, {}, "and neither is an empty one")
})

test("a home directory the OS cannot answer is a path, not a crash", async () => {
  // os.homedir() throws on a very long HOME (ENAMETOOLONG) or, on some shells,
  // with ENOBUFS. Both callers sit outside the sign-in's own try, so the raw
  // SystemError escaped the hook as a rejection and the person saw nothing
  // (2026-11-29 review).
  const savedHome = process.env.HOME
  const savedCodar = process.env.CODAR_HOME
  delete process.env.CODAR_HOME
  try {
    // a value long enough that the OS refuses to answer
    process.env.HOME = "x".repeat(20000)
    assert.doesNotThrow(() => configPath(), "a home the OS refuses does not throw")
    assert.equal(typeof configPath(), "string")
    assert.equal(typeof shownPath("/tmp/anything"), "string")
  } finally {
    if (savedHome === undefined) delete process.env.HOME
    else process.env.HOME = savedHome
    if (savedCodar === undefined) delete process.env.CODAR_HOME
    else process.env.CODAR_HOME = savedCodar
  }
})

test("the config hook hands the config back, and a frozen one is left alone", async () => {
  // The host may read this hook's answer instead of its own object; returning
  // nothing handed it `undefined` (2026-11-29 review). A frozen config is the
  // host's to keep: the write is skipped, and the hook does not throw out of
  // startup.
  const p = await CodarPlugin()
  const cfg = { provider: { other: { name: "别的" } } }
  const back = await p.config(cfg)
  assert.equal(back, cfg, "the config it edited is the one it hands back")
  assert.ok(cfg.provider.codar, "and the entry is on it")

  // Every shape a frozen or sealed config can arrive in, not only the one whose
  // chain is already usable: normalising onto the host's object rejected the
  // hook with a TypeError for the rest (2026-12-13 review).
  for (const [label, cfg] of [
    ["frozen empty", Object.freeze({})],
    ["sealed empty", Object.seal({})],
    ["frozen with a number for provider", Object.freeze({ provider: 5 })],
    ["frozen provider", Object.freeze({ provider: Object.freeze({}) })],
  ]) {
    const out = await p.config(cfg)
    assert.ok(out?.provider?.codar, `${label}: the hook answered no provider entry`)
    assert.equal("codar" in (cfg.provider && typeof cfg.provider === "object" ? cfg.provider : {}), false, `${label}: the host's own object was written to`)
  }
  const frozen = Object.freeze({ provider: Object.freeze({ other: Object.freeze({ name: "别的" }) }) })
  await assert.doesNotReject(async () => p.config(frozen), "a frozen config does not throw")
  assert.equal(frozen.provider.codar, undefined, "and nothing was written onto it")
})

test("the models hook hands back the list, never the provider around it", async () => {
  // host.js: `out.models = Object.fromEntries(Object.entries(next ?? {})…)` —
  // the answer is used as the model list itself. Handing back the provider
  // would list its fields (id, name, api, searches, models…) as models.
  const p = await CodarPlugin()
  const given = { id: "codar", name: "科搭 Codar", api: "https://api.claw.speedai.com/v1", models: { "deepseek-v4.1-flash": modelOf({ id: "deepseek-v4.1-flash" }) } }

  const old = mkToken({ username: "user_1", exp: Math.floor(Date.now() / 1000) - 60 })
  const lapsed = await p.provider.models(given, { auth: { type: "api", key: old } })
  assert.deepEqual(Object.keys(lapsed), ["deepseek-v4.1-flash"], "an expired sign-in keeps the list, not the provider")
  assert.equal(lapsed[Symbol.for("magpie.fellBack")], undefined, "nothing was tried, so nothing fell back")

  const signedOut = await p.provider.models(given, { auth: undefined })
  assert.deepEqual(Object.keys(signedOut), ["deepseek-v4.1-flash"])
})

test("the config hook names the provider and lists the catalog", async () => {
  const p = await CodarPlugin()
  const config = {}
  await p.config(config)
  assert.equal(config.provider.codar.name, "科搭 Codar")
  assert.equal(config.provider.codar.api, "https://api.claw.speedai.com/v1")
  assert.ok(config.provider.codar.models[LISTED_ID])
  assert.ok(config.provider.codar.models[ANTHROPIC_ID], "the anthropic models are listed too")
})

test("the config hook writes the user's own base onto each model", async () => {
  // host.js reads a config model's base as m.provider?.api ?? cfg.api — not
  // the model's own api.url — so the proxy held on that path either way. The
  // models the hook stores still say the address their requests will go to:
  // a file that names the vendor's gateway under a provider pointed
  // elsewhere is a file that lies about the next start. The model's own URL
  // is the bare base: magpie joins its SDK's "/v1" onto it itself (plugins.go).
  const p = await CodarPlugin()
  const config = { provider: { codar: { api: "https://proxy.example/v1" } } }
  await p.config(config)
  assert.equal(config.provider.codar.api, "https://proxy.example/v1", "the provider keeps the user's api")
  assert.equal(config.provider.codar.models[LISTED_ID].api.url, "https://proxy.example", "and each model is written at it, not at the vendor's gateway")
  assert.equal(config.provider.codar.models[ANTHROPIC_ID].api.npm, "@ai-sdk/anthropic", "the per-model SDK is unaffected")
})

test("a model the config hook lists keeps its reasoning and its eyes", async () => {
  // What host.js 0.1.1788 makes of the config entry (its `info()`, the
  // `...(m.reasoning !== undefined ? { reasoning: m.reasoning } : {})` merge):
  // replayed here, since this is the list magpie has before the vendor's
  // catalog can be reached at all.
  const p = await CodarPlugin()
  const config = {}
  await p.config(config)
  const merged = (id) => {
    const m = config.provider.codar.models[id]
    return {
      ...{ temperature: true, toolcall: true, input: { text: true }, output: { text: true } },
      ...(m.reasoning !== undefined ? { reasoning: m.reasoning } : {}),
      ...(m.attachment !== undefined ? { attachment: m.attachment } : {}),
      ...(m.tool_call !== undefined ? { toolcall: m.tool_call } : {}),
      ...(m.modalities?.input ? { input: Object.fromEntries(["text", "image", "audio", "video", "pdf"].map((k) => [k, m.modalities.input.includes(k)])) } : {}),
    }
  }
  const opus = merged(ANTHROPIC_ID)
  assert.equal(opus.reasoning, true, "the config-path list kept reasoning")
  const flash = merged(LISTED_ID)
  assert.equal(flash.input.image, true, "and the vendor's own catalog says this one takes images")
})

test("the config hook keeps a provider name the user set", async () => {
  // magpie keeps a provider's name in providers.json and runs every config
  // hook on each start: writing ours over it would undo a rename made in its
  // UI, with no sign of why. Everything else the entry carries stays too —
  // including model entries the user added or overrode themselves.
  const p = await CodarPlugin()
  const config = { provider: { codar: { name: "我的科搭", options: { note: "kept" }, models: { "my-model": { name: "自建" } } } } }
  await p.config(config)
  assert.equal(config.provider.codar.name, "我的科搭")
  assert.deepEqual(config.provider.codar.options, { note: "kept" })
  // The key is the id: the host reads m.id when creating this row; a custom
  // entry without an id would be a model with no name. Only the key itself is
  // added, nothing else is touched.
  assert.deepEqual(config.provider.codar.models["my-model"], { name: "自建", id: "my-model" }, "the user's own model entry survives, given the id the host reads from its key")
  assert.ok(config.provider.codar.models[LISTED_ID], "the catalog is still filled in")
})

test("the four spellings of the claim state are read as the vendor client reads them", () => {
  // app.asar's um takes the first of the four names that is a real boolean. The
  // plugin took the first name that was merely present, so a body naming two
  // of them — the first null or a string, the second true — was read as
  // "not claimed": the card offered a claim the account could not take, or hid
  // the row's real state.
  assert.equal(signStateOf({ isSigned: null, signed: true }), true, "a null first name does not shadow a later true")
  assert.equal(signStateOf({ signed: "yes", hasSigned: true }), true, "nor does a string")
  assert.equal(signStateOf({ isSigned: false, signed: true }), false, "the first boolean decides, in the client's order")
  assert.equal(signStateOf({ isSigned: "true" }), false, "a name present but not a boolean is still named (drawn as not claimed)")
  assert.equal(signStateOf({}), null, "a body naming none says nothing")
  assert.equal(signStateOf({ isSigned: true, signed: false }), true, "isSigned comes before signed")
})

test("an extra segment beside a success:false claim does not take the day away", async () => {
  // Three dots make a base64url segment look like a JWT's part, and the
  // username rule refused one; the claim-extension segment the vendor may add
  // to a success:false "already claimed" body carries one ("live.v.d1.abc"),
  // and the flag then has to order the body's own codes. Read as the day's
  // statement on every code, the sentence lost to a wrapped code 400 and the
  // day's wait went with it; an inner code that refuses still wins.
  const key = mkToken({ username: "user_1.exp", exp: Math.floor(Date.now() / 1000) + 86400, e: "live.v.d1.abc" })
  assert.equal(usernameOf(key), "user_1.exp", "a token with an extra segment still names its account")
  const p = await CodarPlugin()
  const read = (body) =>
    withFetch(
      {
        "/v1/gettoken": { body: { code: 200, token: 1, agent_token: 0 } },
        "/v1/daily-sign": { body },
      },
      async () => p.auth.checkin(async () => ({ type: "api", key })),
    )
  const flat = await read({ code: 200, success: false, message: "24小时内仅可领取一次", data: { retry_after: 3600 } })
  assert.equal(flat.outcome, "done", "the day's words beside a flat flag are the day claimed")
  assert.ok(flat.until > Date.now() + 3000000, "with the wait it stated")
  const wrapped = await read({ code: 200, success: false, message: "24小时内仅可领取一次", data: { code: 400, retry_after: 3600 } })
  assert.equal(wrapped.outcome, "failed", "an inner code refuses whatever the outer words say")
})

test("a config whose provider is not an object does not take the provider down", async () => {
  // `config.provider ??= {}` leaves a string or a number in place, and writing
  // a property onto one throws: the whole hook fails and the codar provider
  // is not there at startup. An array keeps the write but loses it in
  // JSON.stringify, so it is replaced too.
  for (const bad of ["x", 5, [], true, "科搭"]) {
    const p = await CodarPlugin()
    const config = { provider: bad }
    await p.config(config)
    assert.equal(typeof config.provider, "object", `${JSON.stringify(bad)} becomes an object`)
    assert.ok(!Array.isArray(config.provider), "and not an array, whose named fields would not be written")
    assert.equal(config.provider.codar.name, "科搭 Codar")
    assert.ok(config.provider.codar.models[LISTED_ID])
  }
  const missing = {}
  await (await CodarPlugin()).config(missing)
  assert.equal(missing.provider.codar.api, "https://api.claw.speedai.com/v1", "a config with no provider at all still gets ours")
})

test("the plugin declares no concurrency, as the other community plugins mostly do", async () => {
  // magpie treats an undeclared number as no limit (internal/provider/
  // concurrency.go: 0 is none). The vendor's concurrent_limit_exceeded names
  // one measured answer cannot tell whether the vendor counts per
  // model or per account; either way an account-wide 3 risked throttling
  // idle models. The vendor's 429 reaches magpie as its own
  // refusal, and a person can set a queue in the provider settings.
  const p = await CodarPlugin()
  assert.equal("maxConcurrency" in p.auth, false, "no number on the auth hook")
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url)))
  assert.equal("maxConcurrency" in (pkg.magpie ?? {}), false, "nor in package.json's magpie")
})

test("the plugin leaves a sign-in's renewal timing to magpie, and declares no rotation", async () => {
  // host.js's leadOf renews at its own five minutes when the plugin states
  // none; a twelve-hour lead was a schedule nothing measured. rotating is
  // "the vendor spends a refresh token once": this vendor has no separate
  // refresh token — the token renews with itself — and whether a renewal
  // kills the old one has not been measured.
  const p = await CodarPlugin()
  assert.equal("refreshLead" in p.auth, false, "magpie renews at its own lead")
  assert.equal("rotating" in p.auth, false, "no single-use refresh token to declare")
})

test("claude models go out on the anthropic SDK, the rest on openai-compatible", () => {
  assert.equal(modelOf({ id: "claude-opus-5", protocol: "anthropic_messages" }).api.npm, "@ai-sdk/anthropic")
  assert.equal(modelOf({ id: "deepseek-v4.1-flash", protocol: "openai_chat_completions" }).api.npm, "@ai-sdk/openai-compatible")
})

test("a model's abilities reach both of the host's paths, not just one", () => {
  // host.js builds a config model's capabilities from the top-level
  // m.reasoning / m.attachment / m.tool_call / m.modalities alone (the
  // `...(m.reasoning !== undefined ? …)` merge), and reads the models hook's
  // answer through m.capabilities (`kinds(m.capabilities?.input)`). Only one
  // set was written, so a config-path model had neither reasoning nor image.
  const m = modelOf({ id: "claude-opus-5", protocol: "anthropic_messages", reasoning: true, input: ["text", "image"], output: ["text"] })
  assert.equal(m.reasoning, true, "the config path reads this")
  assert.equal(m.tool_call, true)
  assert.equal(m.attachment, true, "it takes images, so it takes attachments")
  assert.deepEqual(m.modalities.input, ["text", "image"])
  assert.deepEqual(m.modalities.output, ["text"])
  assert.equal(m.capabilities.reasoning, true, "the models hook path reads this")
  assert.equal(m.capabilities.toolcall, true, "and that path's own names for tools and sampling")
  assert.equal(m.capabilities.temperature, true)
  assert.deepEqual(m.capabilities.input, { text: true, image: true, audio: false, video: false, pdf: false })
  assert.deepEqual(m.capabilities.output, { text: true, image: false, audio: false, video: false, pdf: false })

  const plain = modelOf({ id: "deepseek-v4.1-flash", input: ["text"], output: ["text"] })
  assert.equal(plain.reasoning, false)
  assert.equal(plain.attachment, false)
})

test("a fallback list keeps each model's own SDK, not the provider's", () => {
  // host.js builds a config model's SDK as m.provider?.npm ?? cfg.npm ??
  // was?.api.npm ?? … (line ~1696) — api.npm is not read on that path. With
  // only api.npm set, the fallback list gave every model the provider-level
  // openai-compatible, so Claude models lost the anthropic protocol whenever
  // the vendor's catalog could not be fetched.
  const cfg = { npm: "@ai-sdk/openai-compatible", models: { "claude-opus-5": modelOf({ id: "claude-opus-5", protocol: "anthropic_messages" }) } }
  const m = cfg.models["claude-opus-5"]
  const npm = m.provider?.npm ?? cfg.npm ?? m.api?.npm ?? "@ai-sdk/openai-compatible"
  assert.equal(npm, "@ai-sdk/anthropic", "the per-model SDK wins over the provider default")
})

test("catalogOf reads the vendor's shape and refuses one it does not know", () => {
  const list = catalogOf({ catalog: { data: [{ id: "x", context_window: 10, protocol: { type: "anthropic_messages" } }] } })
  assert.equal(list[0].id, "x")
  assert.equal(list[0].protocol, "anthropic_messages")
  assert.equal(catalogOf({ data: "nope" }), null)
  assert.equal(catalogOf({}), null)
})

test("humanSecs says seconds, minutes, hours and days", () => {
  assert.equal(humanSecs(30), "30 秒")
  assert.equal(humanSecs(600), "10 分钟")
  assert.equal(humanSecs(3600), "1 小时")
  assert.equal(humanSecs(3600 + 1800), "1 小时 30 分钟")
  assert.equal(humanSecs(86400 * 2 + 3600), "2 天 1 小时")
})

test("a number of seconds no calendar can say is said as nothing", () => {
  // 1e308 is finite, so every "> 0" check passed it, while ×1000 overflows to
// Infinity — the vendor's words is not a thing a card says.
  assert.equal(humanSecs(Infinity), "", "an infinity is not \"Infinity 天\"")
  assert.equal(humanSecs(1e308), "", "nor is 1e308 \"1.15e+303 天\"")
  assert.match(humanSecs(1e11), /天/, "a long wait a calendar can still say is said")
})

test("a wait a vendor states as a fraction of a second is not said as no wait", () => {
  // Math.round(0.4) is 0, so retry_after 0.4 — a window the vendor opens
// almost now — came out as the vendor's words beside an until 400 ms away: a
  // wait stated as no wait at all. A stated zero is still a zero.
  assert.equal(humanSecs(0.4), "1 秒", "a positive wait rounds up, never to zero")
  assert.equal(humanSecs(0.04), "1 秒")
  assert.equal(humanSecs(0), "0 秒", "a stated zero is said as zero")
})

test("a sub-second wait the vendor states reads as a wait on both cards", async () => {
  const p = await CodarPlugin()
  const u = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
      "/v1/daily-sign/status": { body: { code: 200, data: { isSigned: true, retry_after: 0.4 } } },
      "/api/codar/activities/mine": { body: { code: 200, data: [] } },
    },
    async () => p.auth.usage(auth),
  )
  const win = u.windows.find((w) => w.name === "每日签到")
  assert.doesNotMatch(win.display, /0 秒/, "the row does not say the window opens in no time")
  assert.match(win.display, /1 秒后可再领/)
  assert.ok(win.resetsAt > Date.now(), "and the resetsAt is a time in the future")

  const r = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
      "/v1/daily-sign": { body: { code: 400, message: "24小时内仅可领取一次", data: { retry_after: 0.4 } } },
    },
    async () => p.auth.checkin(auth),
  )
  assert.equal(r.outcome, "done")
  assert.doesNotMatch(r.message, /0 秒/, "nor does the check-in's own words")
  assert.match(r.message, /1 秒后可再领/)
  assert.ok(r.until > Date.now(), "and its until is a time in the future")
})

test("a time past the calendar is not a time, never a rounded one", () => {
  // Two ceilings meet here: Date.toISOString() throws past 8.64e15, and
  // magpie's Go side parses the ISO string with a four-digit-year layout, so
  // a "+275760-…" parses to zero and the time is dropped in silence. A time
  // past the last instant both accept is said as nothing — not clamped to
  // 9999-12-31, which is a date the vendor never stated. (The clamping
  // version was dead code: every caller bounds the wait first, so no test
  // could tell the two apart until this one asked safeTime directly.)
  assert.equal(safeTime(253402300799999), 253402300799999, "the last instant both accept is kept as it is")
  assert.equal(safeTime(253402300800000), 0, "one past it is not a time")
  assert.equal(safeTime(8.64e15), 0, "nor is a time toISOString would throw on")
  assert.equal(safeTime(1e17), 0)
  assert.equal(safeTime(0), 0, "a time that is not one is said as nothing")
  assert.equal(safeTime(-1), 0)
  assert.equal(safeTime(Infinity), 0)
  assert.equal(safeTime(NaN), 0)
  // A boolean or an array is not a time either. Number() reads them as 1 and
  // 3600, which put a moment in 1970 on the card that the vendor never said.
  assert.equal(safeTime(true), 0, "a boolean is not a time")
  assert.equal(safeTime(false), 0)
  assert.equal(safeTime([3600]), 0, "an array is not a time, whatever it holds")
  assert.equal(safeTime(["3600"]), 0)
  assert.equal(safeTime({}), 0, "nor is an object")
  // and the two shapes that do say one still say it
  assert.equal(safeTime("3600"), 3600, "a string that says a number still does")
  assert.equal(safeTime(3600), 3600)
})

test("every request carries the User-Agent the desktop app sends on that host", async () => {
  const p = await CodarPlugin()
  await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 1, agent_token: 0 } },
      "/v1/daily-sign": { body: { code: 400, message: "24小时内仅可领取一次", data: { retry_after: 10 } } },
      "/v1/codar/models": { body: { catalog: { data: [{ id: "x" }] } } },
    },
    async (calls) => {
      await p.auth.checkin(auth)
      await p.provider.models({}, { auth: await auth() })
      const sign = calls.find((c) => c.url.includes("/v1/daily-sign"))
      const cat = calls.find((c) => c.url.includes("/v1/codar/models"))
      assert.equal(sign.init.headers["User-Agent"], "node", "the desktop's own fetch sends `node`")
      assert.equal(cat.init.headers["User-Agent"], "node", "the catalog is read by that same main-process fetch (the sidecar's Go UA is chat only)")
    },
  )
  const out = { headers: {} }
  await p["chat.headers"]({ model: { providerID: "codar" }, provider: { info: { id: "codar" } } }, out)
  assert.equal(out.headers["User-Agent"], "Go-http-client/1.1", "chat goes out through the app's Go sidecar")

  // host.js tells the hook the provider both ways (input.model.providerID and
  // input.provider.info.id); a hook that read only one of them would leave
  // our own requests without the sidecar's UA on the hosts that pass the other
  const viaModel = { headers: {} }
  await p["chat.headers"]({ model: { providerID: "codar" } }, viaModel)
  assert.equal(viaModel.headers["User-Agent"], "Go-http-client/1.1", "our own request is recognised by the model too")

  // host.js always hands in an object with headers, but this hook runs inside
  // every provider's request path: one that is missing the bag is made, not
  // reached into. A shape the host does not send must not throw there.
  const bare = {}
  await p["chat.headers"]({ model: { providerID: "codar" } }, bare)
  assert.equal(bare.headers["User-Agent"], "Go-http-client/1.1", "a bag that is not there is made, not assumed")
})

test("chat.headers leaves another provider's request alone", async () => {
  // Every plugin's chat.headers hook is run for every provider's request
  // (host.js filters only on "is it a function"; the qoder plugin says so
  // too). Setting a User-Agent without checking would rewrite the traffic
  // of every other provider through magpie.
  const p = await CodarPlugin()
  for (const input of [
    { model: { providerID: "qoder-cn" }, provider: { info: { id: "qoder-cn" } } },
    { model: { providerID: "zcode" } },
    { provider: { info: { id: "trae-cn" } } },
    {},
    undefined,
  ]) {
    const out = { headers: {} }
    await p["chat.headers"](input, out)
    assert.deepEqual(out.headers, {}, `left ${JSON.stringify(input)} alone`)
  }
})

test("a request that never answers is aborted and says so in words", async () => {
  // The vendor has hung for 30s before (2026-10-27, every /v1/* 500 after a
  // long wait). The budget is what keeps a card from waiting that long, so
  // the timer's abort is what this exercises: a fetch that answers only when
  // the signal aborts, with a timeout small enough to run in a test.
  const hang = (_url, init) =>
    new Promise((_ok, fail) => {
      init.signal.addEventListener("abort", () => fail(Object.assign(new Error("aborted"), { name: "AbortError" })))
    })
  await assert.rejects(
    () => request("https://api.kuaipaper.com/v1/gettoken", { method: "POST", token: TOKEN, fetchImpl: hang, timeoutMs: 25 }),
    /请求超时/,
    "the timeout is said in words, not left as an AbortError",
  )
})

test("the transport's own refusals reach the card as words, not as its error codes", async () => {
  // The native transport bounds a stream and a silence on its own, and answers
  // a 502 with plain text. Read as a bare Error and as "not JSON", all three
  // reached the card as "codar-proxy: no answer in time" or "HTTP 502"
  // (2026-11-29 review).
  const { request } = testables
  const answer = (status, body, type = "text/plain") => async () => new Response(body, { status, headers: { "Content-Type": type } })
  await assert.rejects(
    () => request("https://api.kuaipaper.com/v1/codar/models", { fetchImpl: async () => { throw Object.assign(new Error("codar: no answer in time"), { code: "no_answer" }) } }),
    (e) => e.message === "请求超时" && Number(e.status) === 0,
    "a transport deadline was not said as a timeout",
  )
  await assert.rejects(
    () => request("https://api.kuaipaper.com/v1/codar/models", { fetchImpl: async () => { throw Object.assign(new Error("厂商应答超过 64 MB，已放弃"), { code: "answer_too_large" }) } }),
    (e) => /64 MB/.test(e.message) && e.code === "answer_too_large",
    "the transport's byte ceiling lost its own sentence",
  )
  await assert.rejects(
    () => request("https://api.kuaipaper.com/v1/codar/models", { fetchImpl: answer(502, "codar-proxy: host not allowed") }),
    (e) => /host not allowed/.test(e.message),
    "a proxy's plain-text refusal was thrown away for a bare HTTP code",
  )

  // The other half of the vocabulary: a socket sentence that names no rule and no
  // action. "read ECONNRESET" on a Chinese card says nothing a person can do, and
  // the check-in's failure line is where it landed (2026-12-31 review). The proxy's
  // *gate* sentences stay above — 2026-11-29 kept those because they say which
  // rule answered — so this is about the connection class only, and both of its
  // roads: the sentence this repository writes and the errno the runtime hands it.
  const p = await CodarPlugin()
  const link = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 9, agent_token: 0 } },
      "/v1/daily-sign": () => { throw Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }) },
    },
    async () => p.auth.checkin(auth),
  )
  assert.equal(link.outcome, "failed", "a broken link is a failed check-in, not a silent one")
  assert.match(link.message, /和科搭的连接中断了/, `the socket errno was printed as itself: ${link.message}`)
  assert.doesNotMatch(link.message, /ECONNRESET/, "the person is not asked to read an errno")

  const closed = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 9, agent_token: 0 } },
      // A Response, not a body object: the proxy answers a 502 as plain text, and
      // withFetch would otherwise JSON-stringify the sentence into a quoted
      // *string*, which parses, which makes the answer carry JSON after all.
      "/v1/daily-sign": new Response("codar-proxy: connection closed before the answer", { status: 502, headers: { "content-type": "text/plain" } }),
    },
    async () => p.auth.checkin(auth),
  )
  assert.match(closed.message, /和科搭的连接中断了/, `the proxy's connection sentence was printed as itself: ${closed.message}`)
  assert.doesNotMatch(closed.message, /codar-proxy/, "and our own internal prefix is not the card's language")

  const gated = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 9, agent_token: 0 } },
      "/v1/daily-sign": new Response("codar-proxy: host not allowed", { status: 502, headers: { "content-type": "text/plain" } }),
    },
    async () => p.auth.checkin(auth),
  )
  assert.match(gated.message, /host not allowed/, "a gate sentence still names the gate that refused")

  // The same road, and the reason the site is a scrubber and not the raw string.
  // A plain-text body is echoed to the card — that was the 2026-11-29 fix — and
  // the sentence the proxy cannot parse is a net/url error quoting a `Location`
  // with a credential in it. Reverting `scrubLine(text.trim())` to `text.trim()`
  // left the whole suite green when the fix landed, which is how this row exists
  // (2026-12-31 re-review): the claim was in the commit message and in three
  // documents, and nothing could turn red for it.
  const leaky = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 9, agent_token: 0 } },
      "/v1/daily-sign": new Response("网关错误：token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJtZSJ9.ffffffffffffffffffffffffffffffff failed", {
        status: 502,
        headers: { "content-type": "text/plain" },
      }),
    },
    async () => p.auth.checkin(auth),
  )
  assert.match(leaky.message, /网关错误/, "the sentence the body states is still the sentence shown")
  assert.doesNotMatch(leaky.message, /eyJ|ffff/, "and a credential-shaped run in it is cut before the card sees it")

  // A refusal whose body is not JSON — a gateway's plain text, an HTML page, an
  // empty body — has no `data.retry_after`, only the header. This is the shape the
  // last round's `until` fix missed: the thrown sentence states the wait, the answer
  // carried none, and nothing pinned it, because every four-status row used a JSON
  // body (2026-12-31 re-review).
  for (const [name, raw] of [["plain text", "Too many requests"], ["an HTML gateway page", "<html><body>503</body></html>"], ["an empty body", ""]]) {
    const plain = await withFetch(
      {
        "/v1/gettoken": { body: { code: 200, token: 9, agent_token: 0 } },
        "/v1/daily-sign": () => new Response(raw, { status: 429, headers: { "content-type": "text/plain", "retry-after": "3600" } }),
      },
      async () => p.auth.checkin(auth),
    )
    assert.equal(plain.outcome, "failed", `${name}: a throttled answer is not a day landed`)
    assert.match(plain.message, /1 小时后可重试/, `${name}: the card states the header's hour`)
    assert.ok(plain.until >= Date.now() + 55 * 60 * 1000 && plain.until <= Date.now() + 3600 * 1000 + 5000, `${name}: and the schedule keeps it: ${plain.until}`)
  }

  // …and the site itself, asked directly. The check-in hook scrubs its message
  // again on the way out, so the row above stays green with the refusal site's
  // `scrubLine` removed — which is why the fix was unpinnable where it was shown:
  // two guards on one road, and a row that only the outer one can see (2026-12-31
  // re-review). `request` has no second guard, so this names the rule.
  await assert.rejects(
    () =>
      request("https://api.kuaipaper.com/v1/points", {
        fetchImpl: answer(
          502,
          "failed to parse Location header \"https://api.kuaipaper.com/x?code=123456\" : invalid character",
        ),
      }),
    (e) => /Location header/.test(e.message) && !/123456/.test(e.message) && !/api\.kuaipaper\.com\/x/.test(e.message),
    "the refusal site echoed the quoted header instead of scrubbing it",
  )
  await assert.rejects(
    () =>
      request("https://api.kuaipaper.com/v1/points", {
        fetchImpl: answer(502, "upstream rejected the bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJtZSJ9.ffffffffffffffffffffffffffffffff"),
      }),
    (e) => /upstream rejected the bearer/.test(e.message) && !/eyJ|ffff/.test(e.message),
    "the refusal site passed a credential-shaped run through to the caller",
  )
  // The sentence road itself, so a proxy sentence reaching any other sink is cut
  // the same way (the site above is one of three callers of `scrub`).
  assert.doesNotMatch(
    scrub('failed to parse Location header "https://api.kuaipaper.com/x?code=123456" : invalid character', ""),
    /code=123456|:\/\//,
    "scrub leaves a quoted address in place",
  )
  assert.match(scrub("限流 rate 已解除", ""), /限流/, "and a sentence with no address is left alone")
  // The boundary of the cut, in both directions. The first version of the rule
  // looked for `://` *anywhere* between two quote characters, which ate English
  // prose (two apostrophes with a URL between them) and left an unquoted address
  // whole; the re-review widened the rule to "cut any quoted span" and 756 tests
  // did not notice, so each side of the line is a row now (2026-12-31).
  assert.equal(
    cutQuoted("it's at https://a.com/p and it's fine, nothing was wrong"),
    "it's at https://a.com/p and it's fine, nothing was wrong",
    "a bare URL between two apostrophes is not a quoted address",
  )
  assert.equal(cutQuoted('服务器繁忙，"限流"未开启，请稍后重试'), '服务器繁忙，"限流"未开启，请稍后重试', "a vendor quoting a word keeps the word")
  assert.equal(
    cutQuoted("详见 https://help.example.com/doc?token=abcdefgh 的说明"),
    "详见 https://help.example.com/doc?… 的说明",
    "a bare URL keeps its face and loses the query a code rides in",
  )
  assert.equal(
    cutQuoted('unbalanced "https://api.kuaipaper.com/x?code=123456 : broken'),
    'unbalanced "https://api.kuaipaper.com/x?… : broken',
    "and an unbalanced quote still does not carry the code out",
  )
  // The rest of the shapes a re-review walked, each now a line: the anchor named
  // three schemes and let a quoted protocol-relative address, a `mailto:` and a
  // `data:` URI through whole, and a code parked in a fragment was unreachable
  // because only a query was cut (2026-12-31).
  assert.equal(cutQuoted('"//evil.test/p?code=123456" next'), "… next", "a quoted address with no scheme is still an address")
  // The other side of the widening, which the re-review found broken: the first
  // version accepted any `[a-z]+:` after a quote, and English has apostrophes and
  // colons — 「"don't: the api's key was rotated"」 lost forty characters of prose,
  // exactly the failure the rule must not cause. The scheme must now be followed by
  // `//` or be one of the four no-authority schemes (2026-12-31).
  assert.equal(
    cutQuoted("say \"don't: the api's key was rotated\" loudly"),
    "say \"don't: the api's key was rotated\" loudly",
    "a contraction is not a scheme, in the spelling that opens a span",
  )
  assert.equal(cutQuoted('say \u201cdon\u2019t: the api\u2019s key was rotated\u201d loudly'), 'say \u201cdon\u2019t: the api\u2019s key was rotated\u201d loudly', "and the curly spelling stays too")
  assert.equal(cutQuoted("isn't: a good day for it's sake"), "isn't: a good day for it's sake", "nor is the same shape outside quotes")
  assert.equal(cutQuoted('"note: the daily cap applies" he said'), '"note: the daily cap applies" he said', "a quoted phrase that merely begins with a word and a colon stays")
  // Recorded as measured, not fixed: a quoted bare domain has no scheme and cannot
  // be told from a quoted phrase, so a code in it survives — the price of not
  // eating prose, and the reason the sentence says so instead of claiming coverage.
  assert.equal(cutQuoted('"a.test/p?code=123456" next'), '"a.test/p?code=123456" next', "a quoted address with no scheme is kept, along with its code")
  assert.equal(
    cutQuoted("see mailto:me@example.com?subject=code123456 now"),
    "see mailto:me@example.com?… now",
    "an unquoted mailto loses its query, which is where the value rides",
  )
  assert.equal(cutQuoted("'mailto:me@example.com?subject=code123456' next"), "… next", "a quoted mailto is cut too")
  assert.equal(cutQuoted('"data:image/png;base64,AAAAcode=123456" next'), "… next", "and a quoted data URI")
  assert.equal(
    cutQuoted("see https://a.test/reset#code=123456 now"),
    "see https://a.test/reset#… now",
    "a code parked in a fragment is cut where a heading is not",
  )
  assert.equal(cutQuoted("详见 https://help.example.com/guide#安装 的说明"), "详见 https://help.example.com/guide#安装 的说明", "a Chinese heading stays")
  assert.equal(
    cutQuoted('"https://a.test/x?code=1" and "https://b.test/y?code=2" back'),
    "… and … back",
    "two quoted addresses in one sentence are both cut",
  )
  // Measured, not claimed correct: a quote inside a quoted address ends the span
  // where it stands, so what follows it survives and the sentence keeps its
  // residue. No vendor sentence of this shape has been seen.
  assert.equal(cutQuoted('"https://a.test/x?t="cb"&u=1" ignored'), '…cb"&u=1" ignored', "a nested quote bounds the span it is in")
})

test("the plugin's timeouts land before magpie's own deadlines", () => {
  // magpie's Go side gives a usage read 20s and a check-in 2 minutes. When
  // the host cuts first the card shows the host's timeout, not the plugin's
// own the vendor's words — so the worst case of each hook must fit inside its own.
  //
  // The two deadlines are written as the literals magpie states, not read
  // from the plugin's own copies of them: compared against the copies, a
  // constant changed to 999s stays green, and the test would be asserting
  // that the plugin agrees with itself.
  const t = testables.timing
  const HOST_USAGE = 20 * 1000
  const HOST_CHECKIN = 120 * 1000
  // usage: four reads at once, so the hook's worst case is one timeout — and
  // the host runs fresh() and a cold infoOf() (a models read, one timeout of
  // its own) before the hook starts. Both have to fit the host's 20s.
  assert.ok(t.TIMEOUT_MS <= t.USAGE_BUDGET_MS, "one usage read gets its full timeout")
  assert.ok(t.USAGE_BUDGET_MS <= HOST_USAGE, "and the whole usage read lands before the host's deadline")
  assert.ok(2 * t.TIMEOUT_MS <= HOST_USAGE, "the host's models read and the usage hook's worst case both fit the 20s")
  // check-in: three reads in a row (points, the claim, points). If three full
  // timeouts did not fit the budget, a slow first read could leave the claim
  // itself only the 1s floor — a claim that would have answered in 3s,
  // reported as a timeout. The budget caps the rest; it lands before the
  // host's 2 minutes.
  assert.ok(3 * t.TIMEOUT_MS <= t.CHECKIN_BUDGET_MS, "a slow first read cannot starve the claim to the 1s floor")
  assert.ok(t.CHECKIN_BUDGET_MS <= HOST_CHECKIN, "and the whole check-in lands before the host's deadline")
  // the constants the plugin records about the host are those deadlines, not
  // whatever a later edit made them
  assert.equal(t.HOST_USAGE_DEADLINE_MS, HOST_USAGE, "the recorded usage deadline is magpie's 20s")
  assert.equal(t.HOST_CHECKIN_DEADLINE_MS, HOST_CHECKIN, "and the recorded check-in deadline its 2 minutes")
})

test("the timeouts each request is given are the ones the budget says", async () => {
  // Every request's timeout is min(TIMEOUT_MS, what is left of the budget),
  // and never under 1s. Measured from the timers request() really sets:
  // a vendor that hangs until aborted, and a clock the test moves forward.
  const realNow = Date.now
  const realSet = globalThis.setTimeout
  let now = realNow()
  Date.now = () => now
  // Timers fire at once so a hung request aborts inside the test's window; the
  // numbers asserted below come from testables.givenTimeouts, what request()
  // was handed. They used to be read off this very spy, which also recorded
  // whatever a runtime socket scheduled in the same window — under a randomized
  // test order a stranger's number landed first and the assertion read that
  // (2026-12-05 test review).
  // our own abort timer fires at once so the test need not wait the cap out;
  // every other timer keeps its delay, because a stranger's timer forced early
  // would be that other test's abort arriving before its own answer
  globalThis.setTimeout = (fn, ms, ...a) => {
    const at = (new Error().stack || "").replace(/\\/g, "/")
    const ours = /(?:lib\/internal\.mjs|\/index\.mjs)/.test(at) && /\.abort\(\)/.test(String(fn))
    return realSet(fn, ours ? 0 : ms, ...a)
  }
  // the values after a mark, read from the plugin's own record. A ring's
  // length stops growing when it is full, so the mark is the sequence number
  const mark = () => testables.givenTimeouts().seq
  const since = (from) => {
    const now = testables.givenTimeouts()
    return now.values.slice(Math.max(0, now.values.length - (now.seq - from)))
  }
  const p = await CodarPlugin()
  const realFetchForTimers = globalThis.fetch
  const hang = async (_u, init) => {
    // each request eats 10s of the clock before it is aborted
    now += 10 * 1000
    await new Promise((_ok, no) => init.signal.addEventListener("abort", () => no(Object.assign(new Error("a"), { name: "AbortError" }))))
  }
  try {
    const real = globalThis.fetch
    globalThis.fetch = hang
    try {
      const at = mark()
      const r = await p.auth.checkin(auth)
      assert.equal(r.outcome, "failed")
      const t = testables.timing
      // first two requests get the whole per-request cap; the third would
      // start with 25 - 20 = 5s left of the budget, but the sign already
      // failed — the check-in makes only the points read and the sign here
      assert.deepEqual(since(at).slice(0, 2), [t.TIMEOUT_MS, t.TIMEOUT_MS], "a fresh budget gives each request its full cap")
    } finally {
      globalThis.fetch = real
    }

    // a budget mostly spent: the floor is 1s, never 0 or negative
    let at = mark()
    now = realNow()
    let calls = 0
    globalThis.fetch = async (u, init) => {
      calls++
      // the first read eats almost the whole budget, then answers
      if (calls === 1) {
        now += testables.timing.CHECKIN_BUDGET_MS + 5000
        return new Response(JSON.stringify({ code: 200, token: 1, agent_token: 0 }), { status: 200 })
      }
      return new Response(JSON.stringify({ code: 400, message: "24小时内仅可领取一次", data: { retry_after: 60 } }), { status: 200 })
    }
    try {
      await p.auth.checkin(auth)
      assert.equal(since(at)[1], 1000, "a spent budget leaves the next request the 1s floor, not 0 or a negative wait")
    } finally {
      globalThis.fetch = realFetchForTimers
    }

    // a budget partly spent: the middle of the expression. Every other reading
    // here lands on the cap (a fresh budget) or on the floor (a spent one), so
    // `min(TIMEOUT_MS, left())` could have been `TIMEOUT_MS` alone and stayed
    // green. 20s of the 25s gone leaves the second request 5s.
    at = mark()
    now = realNow()
    calls = 0
    globalThis.fetch = async () => {
      calls++
      if (calls === 1) {
        now += 20 * 1000
        return new Response(JSON.stringify({ code: 200, token: 1, agent_token: 0 }), { status: 200 })
      }
      return new Response(JSON.stringify({ code: 200, message: "Success" }), { status: 200 })
    }
    try {
      const r = await p.auth.checkin(auth)
      assert.equal(r.outcome, "claimed")
      const t = testables.timing
      assert.equal(since(at)[1], t.CHECKIN_BUDGET_MS - 20 * 1000, "a part-spent budget hands the next request what is left of it, not the full cap")
      // …and the same for the balance read after the claim: it is the third
      // request on this path, and it had its own min() that no reading here
      // reached (the claim and the first read both answered instantly).
      assert.equal(since(at)[2], t.CHECKIN_BUDGET_MS - 20 * 1000, "the read after the claim is handed the same remainder, not the full cap")
    } finally {
      globalThis.fetch = realFetchForTimers
    }
  } finally {
    Date.now = realNow
    globalThis.setTimeout = realSet
  }
})

test("each of the usage hook's four reads is given the per-request cap", async () => {
  // The usage hook had no such reading: only the check-in path was measured,
  // so a mutant that handed the usage reads a different timeout (or dropped
  // the budget out of the expression) stayed green. Measured off the timers
  // request() really sets, as the check-in test above does.
  const realNow = Date.now
  const realSet = globalThis.setTimeout
  const realFetch = globalThis.fetch
  let now = realNow()
  Date.now = () => now
  // as in the check-in reading above: only this code's own abort timer is
  // moved up, the numbers come from what request() was handed
  globalThis.setTimeout = (fn, ms, ...a) => {
    const at = (new Error().stack || "").replace(/\\/g, "/")
    const ours = /(?:lib\/internal\.mjs|\/index\.mjs)/.test(at) && /\.abort\(\)/.test(String(fn))
    return realSet(fn, ours ? 0 : ms, ...a)
  }
  const given = () => {
    const now = testables.givenTimeouts()
    return now.values
  }
  const mark = () => testables.givenTimeouts().seq
  // a vendor that hangs until aborted. The clock stands still, so the four
  // reads (issued together) are all handed the same `left()` — which is what
  // the real path does, since nothing between two of them can move it. That
  // also means the 1s floor on this path is unreachable, so there is nothing
  // here to pin about it; the check-in test above is where the floor bites.
  globalThis.fetch = async (_u, init) =>
    new Promise((_ok, no) => init.signal.addEventListener("abort", () => no(Object.assign(new Error("a"), { name: "AbortError" }))))
  try {
    const p = await CodarPlugin()
    const t = testables.timing
    // A fresh budget hands each read the per-request cap. On its own this
    // cannot tell `min(TIMEOUT_MS, left())` from a bare TIMEOUT_MS — the usage
    // budget (18s) is above the cap (8s), so the two agree — so the reading
    // below spends most of the budget first, where they differ.
    const u = await p.auth.usage(auth)
    assert.match(u.error, /超时/, "a read that never answers is reported as the plugin's own timeout")
    assert.deepEqual(given().slice(-4), [t.TIMEOUT_MS, t.TIMEOUT_MS, t.TIMEOUT_MS, t.TIMEOUT_MS], "every read is given the full per-request cap")
    // The budget is taken at the top of the call, so the only way to spend it
    // between the four reads is to let the clock move: it advances 5s per
    // reading, which walks one call through the cap, the remainder and the
    // floor in that order.
    const before = mark()
    let step = 0
    Date.now = () => {
      const at = now
      now += 5000
      step++
      return at
    }
    await p.auth.usage(auth)
    Date.now = () => now
    void step
    const seen = testables.givenTimeouts()
    assert.deepEqual(
      seen.values.slice(Math.max(0, seen.values.length - (seen.seq - before))),
      [t.TIMEOUT_MS, t.TIMEOUT_MS, 3000, 1000],
      "the four reads walk the cap, the remainder and the 1s floor",
    )
  } finally {
    Date.now = realNow
    globalThis.setTimeout = realSet
    globalThis.fetch = realFetch
  }
})

test("a request that has already answered is not aborted later", async () => {
  // request() arms an abort timer and clears it in `finally`. Deleting that
  // clearTimeout left every test green: the answer arrived either way. What
  // it costs is a stray timer per request that aborts a signal nobody is
  // reading any more — and, on a hook that runs on every card refresh, a
  // pile of them.
  const realFetch = globalThis.fetch
  let signal
  globalThis.fetch = async (_u, init) => {
    signal = init.signal
    return new Response(JSON.stringify({ code: 200 }), { status: 200, headers: { "Content-Type": "application/json" } })
  }
  try {
    const body = await request("https://api.claw.speedai.com/v1/x", { token: "t", timeoutMs: 40 })
    assert.deepEqual(body, { code: 200 })
    assert.equal(signal.aborted, false, "an answered request is not aborted while it is answering")
    await new Promise((ok) => setTimeout(ok, 150))
    assert.equal(signal.aborted, false, "nor once the timeout it did not need has passed")
  } finally {
    globalThis.fetch = realFetch
  }
})

test("the token sign-in reads this machine's Codar login, and takes a pasted one", async () => {
  const p = await CodarPlugin()
  const tokenMethod = p.auth.methods.find((m) => m.label === "科搭令牌（留空读本机）")
  // One entry, two sources. It is not keyless: magpie calls a keyless method
  // with no prompts at all, and the optional pasted-token field is exactly
  // what the merged entry has to show.
  assert.equal(tokenMethod.keyless, undefined, "the optional field is shown, so the method is not keyless")
  assert.equal(typeof tokenMethod.authorize, "function")
  assert.deepEqual(tokenMethod.prompts.map((q) => q.key), ["token"], "one optional token field")
  assert.equal(tokenMethod.prompts[0].validate(""), null, "an empty field is a choice (read this machine), not an error")
  assert.deepEqual(
    p.auth.methods.map((m) => m.label),
    ["科搭令牌（留空读本机）", "科搭OAuth登录", "科搭账号密码登录"],
    "the token entry first, then the one page with the vendor's two ways in, and the password one after the page its IP check hands on to",
  )
  assert.deepEqual(
    p.auth.methods.find((m) => m.label === "科搭账号密码登录").prompts.map((q) => q.key),
    ["username", "password"],
    "the password sign-in asks for the account and the password, in that order",
  )

  // A pasted token gets the checks the app's own file gets: visible ASCII, an
  // account name, and not past its exp. One that failed here would be saved
  // and then fail on the card.
  const pastedToken = mkToken({ username: "user_9", exp: Math.floor(Date.now() / 1000) + 86400 })
  const pasted = await tokenMethod.authorize({ token: pastedToken })
  assert.equal(pasted.type, "success", "a pasted token signs in")
  assert.equal(pasted.access, pastedToken, "handed over as typed")
  assert.equal(pasted.expires, expiresAt(pastedToken), "with the exp the token states, so magpie renews ahead of it")
  assert.equal((await tokenMethod.authorize({ token: `${pastedToken.slice(0, 12)} ${pastedToken.slice(12)}` })).type, "failed", "a token with a space in it is refused")
  assert.match((await tokenMethod.authorize({ token: `${pastedToken.slice(0, 12)} ${pastedToken.slice(12)}` })).error, /无法识别/)
  assert.match((await tokenMethod.authorize({ token: mkToken({ exp: Math.floor(Date.now() / 1000) + 60 }) })).error, /没有账号名/, "a token that names no account is refused")
  assert.match((await tokenMethod.authorize({ token: mkToken({ username: "user_9", exp: 1 }) })).error, /已过期/, "a lapsed token is refused, not saved")

  // a file the app would leave: nested provider → speedai → token. The
  // directory name avoids the proxy sweep's own prefix: a fixture that idled
  // past the grace beside a real start's sweep would be somebody's dead shell.
  const dir = mkdtempSync(join(tmpdir(), "codar-appcfg-"))
  const file = join(dir, "config.json")
  const token = mkToken({ username: "user_1", exp: Math.floor(Date.now() / 1000) + 86400 })
  writeFileSync(file, JSON.stringify({ provider: { speedai: { token, username: "user_1" } } }))
  try {
    assert.equal(appToken(file).token, token, "the token is handed over as it is")
    // a config written on Windows may start with a BOM; JSON.parse refuses
    // the whole file over it, which read as "the config is broken"
    writeFileSync(file, "﻿" + JSON.stringify({ provider: { speedai: { token } } }))
    assert.equal(appToken(file).token, token, "a config with a BOM is read, not called corrupt")
    writeFileSync(file, JSON.stringify({ provider: { speedai: { token } } }))
    assert.match(appToken(join(dir, "nope.json")).error, /没找到/)
    // a file that is there but cannot be read is not "not found": telling the
    // user to sign in once on this machine would not fix a permission
    const dirError = appToken(dir)
    assert.match(dirError.error, /读不了/, "an unreadable path says so")
    assert.doesNotMatch(dirError.error, /先在这台机器上登录/, "and does not send them to sign in again")

    writeFileSync(file, "{ not json")
    assert.match(appToken(file).error, /读不出 JSON/)

    writeFileSync(file, JSON.stringify({ provider: { speedai: {} } }))
    assert.match(appToken(file).error, /没有 provider\.speedai\.token/)

    writeFileSync(file, JSON.stringify({ provider: { speedai: { token: "eyJ\u200Babc" } } }))
    assert.match(appToken(file).error, /无法识别/, "an invisible character is refused here, not by fetch")

    // A list is not a credential. `String([token])` is the token itself, so the
    // first cut accepted a one-element array from the app's file while `tokenOf`
    // — the sibling reader of the same field, and the rule this file states for a
    // key — refuses it (2026-12-31 review: two readers, one answer each).
    writeFileSync(file, JSON.stringify({ provider: { speedai: { token: [token] } } }))
    assert.match(appToken(file).error, /没有 provider\.speedai\.token/, "a list-shaped token is not a token")
    writeFileSync(file, JSON.stringify({ provider: { speedai: { token: { token } } } }))
    assert.match(appToken(file).error, /没有 provider\.speedai\.token/, "nor is an object-shaped one")
    writeFileSync(file, JSON.stringify({ provider: { speedai: { token: 12345678901234 } } }))
    assert.match(appToken(file).error, /没有 provider\.speedai\.token/, "nor a bare number")

    const old = mkToken({ username: "user_1", exp: Math.floor(Date.now() / 1000) - 60 })
    writeFileSync(file, JSON.stringify({ provider: { speedai: { token: old } } }))
    assert.match(appToken(file).error, /已过期/, "a lapsed token is caught before magpie saves it")

    // the method as magpie calls it: authorize() answers in the host's own
    // shape, reading the one file the app writes (CODAR_HOME points it at
    // this temp dir, as it points the app). It takes no path from the
    // caller: magpie's sign-in API must not become a JSON-file reader.
    const had = process.env.CODAR_HOME
    process.env.CODAR_HOME = dir
    try {
      rmSync(file, { force: true })
      const none = await tokenMethod.authorize({})
      assert.equal(none.type, "failed", "no file is a refusal with words")
      assert.match(none.error, /没找到/)

      const old = mkToken({ username: "user_1", exp: Math.floor(Date.now() / 1000) - 60 })
      writeFileSync(file, JSON.stringify({ provider: { speedai: { token: old } } }))
      const lapsed = await tokenMethod.authorize({})
      assert.equal(lapsed.type, "failed", "the lapsed token is refused, not handed to magpie")
      assert.match(lapsed.error, /已过期/)

      writeFileSync(file, JSON.stringify({ provider: { speedai: { token } } }))
      // handed over in the shape the host renews (access/refresh/expires):
      // a bare key would be kept as an api sign-in that nothing renews
      const fresh = await tokenMethod.authorize({})
      assert.equal(fresh.type, "success")
      assert.equal(fresh.access, token, "the app's own token, handed over")
      assert.equal(fresh.refresh, token)
      assert.equal(fresh.expires, expiresAt(token))
      const other = await tokenMethod.authorize({ file: join(dir, "other.json") })
      assert.equal(other.access, token, "an argument names no other file: the path is the app's own")
    } finally {
      if (had === undefined) delete process.env.CODAR_HOME
      else process.env.CODAR_HOME = had
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("the token never leaves in a message", async () => {
  const p = await CodarPlugin()
  const r = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 1, agent_token: 0 } },
      "/v1/daily-sign": new Response(`{"detail":"bad token ${TOKEN}"}`, { status: 400, headers: { "Content-Type": "application/json" } }),
    },
    async () => p.auth.checkin(auth),
  )
  // the head is not enough: a server that quotes only the payload or the
  // signature back would pass a head-only assertion
  for (const part of TOKEN.split(".")) assert.ok(!r.message.includes(part.slice(0, 12)) || part.length < 12, `no segment of the token survives: ${r.message}`)
  assert.doesNotMatch(r.message, new RegExp(TOKEN.slice(0, 20)))
})

test("the points are a wallet window, so routing has a figure for this account", async () => {
  // magpie's routing page says "what's left not known yet" for an account
  // whose windows are all aside or text (routedAllowance skips them). The
  // points are a prepaid wallet: Balance leaves it known, with the figure
  // left, and no share invented (magpie #3950).
  const until = Math.floor(Date.now() / 1000) + 3600
  const p = await CodarPlugin()
  const u = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 2348, agent_token: 4000 } },
      "/v1/daily-sign/status": { body: { code: 200, data: { isSigned: true, retry_after: 60 } } },
      "/api/codar/activities/mine": {
        body: { code: 200, data: [{ status: "active", free_until: until, remaining_quota: null, user_quota_limit: null, model_ids: ["auto", "deepseek-v4.1-flash"] }] },
      },
    },
    async () => p.auth.usage(auth),
  )
  const wallet = u.windows.find((w) => w.name === "点数余额")
  assert.ok(wallet, "the wallet window is there")
  assert.equal(wallet.balance, 2348, "the figure left, as a wallet reading")
  assert.equal(wallet.used, undefined, "no share invented for a wallet")
  assert.equal(wallet.aside, undefined, "not set aside: it still counts")
})

test("an activity whose model ids spell the token is not drawn", async () => {
  // The card shows the first two ids, but the activity's own list is where
  // the token's pieces are: one id per piece, in order, and a reader who
  // looks at the card has them. A split of the token — or of a base32 copy
  // of it — across the ids costs the activity, not the card.
  const until = Math.floor(Date.now() / 1000) + 3600
  const A = "abcdefghijklmnopqrstuvwxyz234567"
  const b32 = (buf) => {
    let bits = 0
    let acc = 0
    let out = ""
    for (const c of buf) {
      acc = (acc << 8) | c
      bits += 8
      while (bits >= 5) {
        bits -= 5
        out += A[(acc >> bits) & 31]
      }
    }
    return bits ? out + A[(acc << (5 - bits)) & 31] : out
  }
  const pct = [...Buffer.from(TOKEN, "latin1")].map((n) => `%${n.toString(16).padStart(2, "0")}`).join("")
  const splits = [
    ["plain", TOKEN.match(/.{1,10}/g)],
    ["percent", pct.match(/.{1,10}/g)],
    ["base32", b32(Buffer.from(TOKEN, "latin1")).match(/.{1,10}/g)],
    ["base32 (padded)", b32(Buffer.from(TOKEN, "latin1")).match(/.{1,10}/g).map((piece, i) => `${piece} ${"ordinary model description ".repeat(4)}${i}`)],
  ]
  for (const [label, ids] of splits) {
    const p = await CodarPlugin()
    const u = await withFetch(
      {
        "/v1/gettoken": { body: { code: 200, token: 1, agent_token: 4 } },
        "/v1/daily-sign/status": { body: { code: 200, data: { isSigned: true, retry_after: 60 } } },
        "/api/codar/activities/mine": {
          body: {
            code: 200,
            data: [
              { status: "active", free_until: until, remaining_quota: null, model_ids: ids },
              { status: "active", free_until: until, remaining_quota: null, model_ids: ["auto"] },
            ],
          },
        },
      },
      async () => p.auth.usage(auth),
    )
    const free = u.windows.filter((w) => w.name.startsWith("免费模型"))
    assert.ok(!JSON.stringify(u).includes(ids[1]), `${label}: no piece of the token is drawn`)
    if (label === "plain") {
      // each piece is a window of the token, so the two the name shows are cut
      // to "…"; the activity itself stays, and the rest is only counted.
      assert.equal(free.length, 2, `${label}: the activity stays, its ids cut`)
      assert.match(free[0].name, /…/, `${label}: the shown ids are cut`)
    } else {
      // an encoded piece is nothing the per-id cut can see; the activity is
      // the pieces in order and is not drawn at all.
      assert.equal(free.length, 1, `${label}: only the ordinary activity is drawn`)
      assert.equal(free[0].name, "免费模型 · auto", `${label}: the split costs the activity`)
    }
  }
})

test("a split written in base64, base64url or hex is the key too", () => {
  // The split detectors knew base32 and percent but not the two base codings
  // or hex. Thirty six-character chunks of `base64(token)` therefore served as
  // model ids, and the pieces reassembled into the whole token on the card and
  // in the model table — while `scripts/catalog.mjs`'s own gate caught the same
  // split, which is the shape this repository keeps paying for: one question,
  // two answers (2026-12-12 review).
  const token = "eyJhbGciOiJIUzI1NiJ9.eyJ1c2VybmFtZSI6InVzZXJfMTgwMjQxNjI4ODJfOTgwNSIsImV4cCI6MTc5NzAwMDAwMH0.c2lnbmF0dXJlc2lnbmF0dXJl"
  const bytes = Buffer.from(token, "latin1")
  const spellings = {
    plain: token,
    base64: bytes.toString("base64"),
    base64url: bytes.toString("base64url"),
    hex: bytes.toString("hex"),
  }
  for (const [label, spelled] of Object.entries(spellings)) {
    assert.equal(testables.splitFields(spelled.match(/.{1,10}/g), token), true, `${label}: the pieces spell the key`)
  }
  const ids = spellings.base64.match(/.{1,6}/g)
  const body = { data: ids.map((id) => ({ id, display_name: id, protocol: { type: "openai_chat_completions" } })) }
  assert.equal(catalogOf(body, token), null, "a base64 split of the token is not a model list")
})

test("vendor strings are cleaned, and an id that needs cleaning is left out", () => {
  const list = catalogOf({
    data: [
      { id: "ok", display_name: "Fine\u0007Name", protocol: { type: "openai_chat_completions" } },
      { id: "trim", display_name: "  GLM 4.6  ", protocol: { type: "openai_chat_completions" } },
      { id: "bad\u0001id", display_name: "Bad", protocol: { type: "openai_chat_completions" } },
      { id: "  ", display_name: "Blank" },
    ],
  })
  assert.deepEqual(list.map((m) => m.id), ["ok", "trim"], "the two unusable ids are left out")
  // A name with an invisible separator inside a word is not cleaned to one
  // line: the shape pass folds it, which is the folded-credential spelling the
  // catalog gate refuses, so the record is named by its id (2026-12-24 review —
  // keyless catalogOf kept the cleaned line while catalogOf with a token cut it,
  // and the generator is the keyless caller).
  assert.equal(list[0].name, "ok", "a name carrying a control character is named by its id")
  assert.equal(list[1].name, "GLM 4.6", "a name that only needs trimming keeps its cleaned line")
})

test("a reply that starts with a byte-order mark still reads", async () => {
  // Node's fetch and Bun's both drop a leading BOM from text(), but the
  // fetch the host hands in need not: this stub answers text() with the BOM
  // still in it, which is what the plugin's own strip is for.
  const p = await CodarPlugin()
  const bodied = (body) => ({ ok: true, status: 200, text: async () => body })
  const real = globalThis.fetch
  globalThis.fetch = async (url) =>
    String(url).includes("/v1/gettoken")
      ? bodied(JSON.stringify({ code: 200, token: 1, agent_token: 0 }))
      : bodied('\uFEFF{"code":200,"message":"Success"}')
  try {
    const r = await p.auth.checkin(auth)
    assert.equal(r.outcome, "claimed", "a BOM is not a broken reply")
  } finally {
    globalThis.fetch = real
  }
})

test("a token quoted back in an error is cut by its shape, even with no token in hand", async () => {
  // The getAuth-throw path has no token to split on. A vendor (or the fetch
  // underneath) that quotes the credential back must still not put it on the
  // card: the shape of a JWT is what is cut.
  const jwt = mkToken({ username: "user_1", exp: Math.floor(Date.now() / 1000) + 3600 })
  const boom = Object.assign(new Error(`bad key ${jwt}`), {})
  const p = await CodarPlugin()
  const r = await p.auth.checkin(async () => {
    throw boom
  })
  assert.doesNotMatch(r.message, new RegExp(jwt.slice(10, 30)))
  assert.match(r.message, /…/)

  const u = await p.auth.usage(async () => {
    throw boom
  })
  assert.doesNotMatch(u.error, new RegExp(jwt.slice(10, 30)))
})

test("a message is one line", async () => {
  const p = await CodarPlugin()
  const r = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 1, agent_token: 0 } },
      "/v1/daily-sign": { body: { code: 500, message: "line one\nline two\u0007" } },
    },
    async () => p.auth.checkin(auth),
  )
  assert.equal(r.message, "line one line two", "control characters never reach the card")
})

test("the read-from-this-machine sign-in follows CODAR_HOME, as the app does", () => {
  // `codar config path` answers <CODAR_HOME>/config.json when CODAR_HOME is
  // set (verified against the installed app's sidecar), so the plugin reads
  // the same file the app would have written.
  const dir = mkdtempSync(join(tmpdir(), "codar-home-"))
  const token = mkToken({ username: "user_1", exp: Math.floor(Date.now() / 1000) + 86400 })
  writeFileSync(join(dir, "config.json"), JSON.stringify({ provider: { speedai: { token } } }))
  const had = process.env.CODAR_HOME
  process.env.CODAR_HOME = dir
  try {
    assert.deepEqual(appToken(), { token }, "the default path follows CODAR_HOME")
  } finally {
    if (had === undefined) delete process.env.CODAR_HOME
    else process.env.CODAR_HOME = had
    rmSync(dir, { recursive: true, force: true })
  }
})

test("without CODAR_HOME the file is the app's under the home directory", () => {
  // the path alone, not a read: this machine's own ~/.codar must not decide
  // what a test sees
  const had = process.env.CODAR_HOME
  delete process.env.CODAR_HOME
  try {
    assert.equal(configPath(), join(homedir(), ".codar", "config.json"))
  } finally {
    if (had !== undefined) process.env.CODAR_HOME = had
  }
})

test("a token with no account name is refused at sign-in, not saved", () => {
  // Every call the plugin makes sends the account name from the token's own
  // claims. A token without one used to be saved and then fail on the card.
  const dir = mkdtempSync(join(tmpdir(), "codar-appcfg-"))
  const file = join(dir, "config.json")
  const nameless = mkToken({ exp: Math.floor(Date.now() / 1000) + 86400 })
  writeFileSync(file, JSON.stringify({ provider: { speedai: { token: nameless } } }))
  try {
    assert.match(appToken(file).error, /没有账号名/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("the module exports one function, the plugin: magpie runs every exported function", async () => {
  // host.js servers() takes every function the module exports as a plugin
  // entry and calls it with the plugin input. A helper exported for a test
  // would run as a second plugin in every magpie, and a throw from it marks
  // the whole package as failed to load. Pure helpers live on `testables`.
  const seen = new Set()
  const entries = []
  for (const v of Object.values(mod)) {
    if (seen.has(v)) continue
    seen.add(v)
    if (typeof v === "function") entries.push(v)
  }
  assert.equal(entries.length, 1, `one entry, not ${entries.length}`)
  assert.equal(entries[0], CodarPlugin)
  // No default export either: OpenCode 2.x reads a package's default as its
  // {id, setup(ctx)} object and has no fallback for a 1.x plugin's named
  // functions, so a default here would be misread there.
  assert.ok(!("default" in mod), "index.mjs has no default export")
})

test("a sign-in with no token says to sign in, and a token with no name says which", async () => {
  const p = await CodarPlugin()
  const none = await p.auth.checkin(async () => ({ type: "api", key: "" }))
  assert.equal(none.outcome, "failed")
  assert.match(none.message, /没有登录信息/)

  const spaces = await p.auth.checkin(async () => ({ type: "api", key: "  \n " }))
  assert.match(spaces.message, /没有登录信息/, "whitespace only is an empty key, not an unusable one")

  const zero = await p.auth.checkin(async () => ({ type: "api", key: "eyJ\u200Babc" }))
  assert.match(zero.message, /无法识别/, "a key with an invisible character in it cannot be sent")

  const nameless = mkToken({ exp: Math.floor(Date.now() / 1000) + 60 })
  const r = await p.auth.checkin(async () => ({ type: "api", key: nameless }))
  assert.match(r.message, /没有账号名/)
})

test("a getAuth that throws fails the hook; the usage read marks a 401 as expired", async () => {
  // checkin's own answer carries no signIn: host.js's checkinOf keeps only
  // outcome, credit, streak, message and until, so a signIn here would be
  // written and never read. What marks an account is usage's.
  const p = await CodarPlugin()
  const plain = await p.auth.checkin(async () => {
    throw new Error("no account")
  })
  assert.equal(plain.outcome, "failed")
  assert.equal(plain.message, "no account")

  const denied = Object.assign(new Error("denied"), { status: 401 })
  const r = await p.auth.checkin(async () => {
    throw denied
  })
  assert.equal(r.outcome, "failed")
  assert.equal(r.signIn, undefined, "the check-in's own answer has no signIn to be read")

  const u = await p.auth.usage(async () => {
    throw denied
  })
  assert.equal(u.signIn, "expired")
  assert.ok(u.error)
})

test("usage with no token is an error, not a zero", async () => {
  const p = await CodarPlugin()
  const u = await p.auth.usage(async () => ({ type: "api", key: "" }))
  assert.match(u.error, /没有登录信息/)
  const nameless = mkToken({ exp: Math.floor(Date.now() / 1000) + 60 })
  const u2 = await p.auth.usage(async () => ({ type: "api", key: nameless }))
  assert.match(u2.error, /没有账号名/)
  // a key that is there but cannot go in a header says so, as check-in does:
  // "sign in again" would send the user to the wrong place
  const broken = await p.auth.usage(async () => ({ type: "api", key: "eyJ\u200Babc" }))
  assert.match(broken.error, /无法识别/)
})

test("an answer that is not JSON is a failure with its reason, not a crash", async () => {
  const p = await CodarPlugin()
  const r = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 1, agent_token: 0 } },
      "/v1/daily-sign": new Response("<html>bad gateway</html>", { status: 200, headers: { "Content-Type": "text/html" } }),
    },
    async () => p.auth.checkin(auth),
  )
  assert.equal(r.outcome, "failed")
  assert.match(r.message, /不是 JSON/)
})

test("a JWT whose payload is not JSON reads as no claims", () => {
  const broken = `a.${Buffer.from("not json").toString("base64url")}.c`
  assert.equal(payloadOf(broken), null)
})

test("a credential with not exactly three parts is not read as a JWT", () => {
  // The vendor's client takes the middle of a three-part token; the plugin
  // reads the middle too, but only of something shaped like a JWT. A
  // two-part string whose middle happens to decode as claims was read as the
  // account's claims, and every request then named an account the token
  // never carried.
  const claims = Buffer.from(JSON.stringify({ username: "bob", exp: 1_900_000_000 })).toString("base64url")
  assert.equal(payloadOf(`header.${claims}`), null, "two parts is not a token")
  assert.equal(payloadOf(`${claims}`), null, "nor is one")
  assert.equal(payloadOf(`header.${claims}.sig.extra`), null, "nor is four")
  assert.equal(usernameOf(`header.${claims}`), "", "and no account name comes out of it")
  assert.equal(payloadOf(`header.${claims}.sig`).username, "bob", "three is")
})

test("a token runs out at the second it names, as the vendor's client reads it", () => {
  // app.asar's Zh: `i*1e3 - t <= 0 ? "expired"`. Read as `>` the exact
  // instant would be one more second of life the client does not give.
  const real = Date.now
  const at = 1_800_000_000
  try {
    Date.now = () => at * 1000
    assert.equal(expired(mkToken({ username: "u", exp: at })), true, "the second it names is already gone")
    Date.now = () => at * 1000 - 1
    assert.equal(expired(mkToken({ username: "u", exp: at })), false, "the millisecond before it is not")
  } finally {
    Date.now = real
  }
})

test("a claim whose point reads fail still claims, with no made-up credit", async () => {
  // The claim is what the vendor said; the points are a bonus we can only
  // report when both reads worked. A failed read must not turn a claim into
  // a failure, and must not report 0 as if it were the amount.
  let n = 0
  const p = await CodarPlugin()
  const r = await withFetch(
    {
      "/v1/gettoken": () => {
        n += 1
        return new Response(JSON.stringify({ detail: "boom" }), { status: 500 })
      },
      "/v1/daily-sign": { body: { code: 200, message: "Success" } },
    },
    async () => p.auth.checkin(auth),
  )
  assert.equal(n, 2, "both point reads were tried")
  assert.equal(r.outcome, "claimed")
  assert.equal(r.credit, undefined, "an unreadable read states no credit, not 0")
  // magpie prints "%s check-in: %s +%g" from whatever it was handed, and a
  // missing credit arrives as 0: the message has to say the number is unknown,
  // or the claim reads as "+0" gained.
  assert.match(r.message, /点数变动未读到/)
  // with both reads readable there is no caveat
  let m = 0
  const readable = await withFetch(
    {
      "/v1/gettoken": () => {
        m += 1
        return new Response(JSON.stringify(m === 1 ? { code: 200, token: 500, agent_token: 3978 } : { code: 200, token: 500, agent_token: 4000 }), { status: 200 })
      },
      "/v1/daily-sign": { body: { code: 200, message: "Success" } },
    },
    async () => p.auth.checkin(auth),
  )
  assert.equal(readable.credit, 22, "a readable delta was not reported")
  assert.equal(/点数变动未读到/.test(readable.message), false, "a readable claim carried the caveat")
})

test("a reward that lands on the agent points is reported, and a fall is not a reward", async () => {
// The vendor only says a claim gives the vendor's words — it does not say which
  // balance holds it, and the agent balance has moved (3978 → 4000 across a
  // day) while the general one stayed put. Read from the general balance
  // alone, that reward was a 0.
  let n = 0
  const p = await CodarPlugin()
  const r = await withFetch(
    {
      "/v1/gettoken": () => {
        n += 1
        return new Response(JSON.stringify(n === 1 ? { code: 200, token: 500, agent_token: 3978 } : { code: 200, token: 500, agent_token: 4000 }), { status: 200 })
      },
      "/v1/daily-sign": { body: { code: 200, message: "Success" } },
    },
    async () => p.auth.checkin(auth),
  )
  assert.equal(r.credit, 22, "the agent balance's gain is this claim's reward")

  // a balance that fell between the reads is the app spending, not this
  // claim: the reward on the other balance still stands
  let m = 0
  const q = await CodarPlugin()
  const s = await withFetch(
    {
      "/v1/gettoken": () => {
        m += 1
        return new Response(JSON.stringify(m === 1 ? { code: 200, token: 500, agent_token: 3978 } : { code: 200, token: 480, agent_token: 4000 }), { status: 200 })
      },
      "/v1/daily-sign": { body: { code: 200, message: "Success" } },
    },
    async () => q.auth.checkin(auth),
  )
  assert.equal(s.credit, 22, "a fall is not subtracted from the reward")
})

test("each endpoint is asked with its own method, host, body and credential", async () => {
  // The plugin's core design is the split: chat and the catalog on the claw
  // gateway, the account, check-in and points on kuaipaper — and each read
  // is a POST with a JSON body or a GET without one. A stub that matched on
  // a path substring saw none of it; a regression here is every request
  // 401/404 in production while the suite stays green.
  const p = await CodarPlugin()
  const calls = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
      "/v1/daily-sign/status": { body: { code: 200, data: { isSigned: true, retry_after: 60 } } },
      "/api/codar/activities/mine": { body: { code: 200, data: [] } },
      "/v1/daily-sign": { body: { code: 400, message: "24小时内仅可领取一次", data: { retry_after: 60 } } },
      "/v1/codar/models": { body: { object: "list", data: [{ id: "x" }] } },
    },
    async (calls) => {
      await p.auth.usage(auth)
      await p.auth.checkin(auth)
      await p.provider.models({ models: {} }, { auth: await auth() })
      return calls
    },
  )
  const seen = calls.map((c) => {
    const u = new URL(c.url)
    return {
      method: c.method,
      host: u.host,
      path: u.pathname,
      auth: c.init.headers.Authorization,
      ua: c.init.headers["User-Agent"],
      type: c.init.headers["Content-Type"],
      body: c.init.body,
    }
  })
  const one = (path, method) => {
    const hit = seen.filter((s) => s.path === path && s.method === method)
    assert.ok(hit.length > 0, `${method} ${path} was made`)
    return hit[0]
  }

  const points = one("/v1/gettoken", "POST")
  assert.equal(points.host, "api.kuaipaper.com", "points are the account host's")
  assert.equal(points.auth, `Bearer ${TOKEN}`, "with the account's own bearer token")
  assert.deepEqual(JSON.parse(points.body), { username: "user_1", token: 0 }, "and the account name in the body")

  const status = one("/v1/daily-sign/status", "POST")
  assert.equal(status.host, "api.kuaipaper.com")
  assert.deepEqual(JSON.parse(status.body), { username: "user_1" })

  const sign = one("/v1/daily-sign", "POST")
  assert.equal(sign.host, "api.kuaipaper.com")
  assert.equal(sign.auth, `Bearer ${TOKEN}`)
  assert.deepEqual(JSON.parse(sign.body), { username: "user_1" })

  const acts = one("/api/codar/activities/mine", "GET")
  assert.equal(acts.host, "api.claw.speedai.com", "activities are the gateway host's")
  assert.equal(acts.auth, `Bearer ${TOKEN}`)
  assert.equal(acts.body, undefined, "a GET carries no body")

  const cat = one("/v1/codar/models", "GET")
  assert.equal(cat.host, "api.claw.speedai.com")
  assert.equal(cat.body, undefined)

  for (const s of seen) {
    assert.equal(s.type, "application/json", "every request says it is JSON")
    assert.equal(s.ua, "node", "and goes out as the desktop's own fetch does")
  }
})

test("a 200 whose body says the token is invalid marks the account expired", async () => {
  // Measured: /v1/daily-sign answers HTTP 200 with {"code":401,"message":
  // "Invalid token"} for a token it will not take. Read as an HTTP error
  // this branch never runs, and the card keeps showing a stale balance.
  const p = await CodarPlugin()
  const r = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
      "/v1/daily-sign": { body: { code: 401, message: "Invalid token" } },
    },
    async () => p.auth.checkin(auth),
  )
  assert.equal(r.outcome, "failed")
  assert.match(r.message, /登录已过期/)
})

test("a usage read with a locally expired token never reaches the vendor", async () => {
  // The token says when it runs out; past that every call would be a 401.
  // Said here as expired, the card marks the account and no request goes out
// — a read that asked anyway showed the vendor's words instead of "sign in".
  const old = mkToken({ username: "user_1", exp: Math.floor(Date.now() / 1000) - 60 })
  const p = await CodarPlugin()
  await withFetch({}, async (calls) => {
    const u = await p.auth.usage(async () => ({ type: "api", key: old }))
    assert.equal(u.signIn, "expired", "the account is marked for magpie")
    assert.match(u.error, /登录已过期/)
    assert.equal(calls.length, 0, "and nothing was sent")
  })
})

test("the vendor's catalog shape, as it answers today, is read field for field", () => {
  // Measured 2026-10-29: top-level {object:"list", data:[…]}, reasoning an
  // OBJECT ({default, levels}) rather than a boolean, modalities arrays,
  // protocol an object with a type. A catalog read through a shape we only
  // imagine loses context, images, or the protocol without a word.
  const live = {
    object: "list",
    schema_version: 1,
    config_version: 7,
    data: [
      {
        id: "claude-opus-5",
        display_name: "claude-opus-5",
        context_window: 1000000,
        input_modalities: ["text"],
        output_modalities: ["text"],
        protocol: { type: "anthropic_messages", method: "POST", path: "/v1/messages", authentication: "x-api-key" },
        reasoning: { default: "high", levels: [{ id: "off" }, { id: "low" }] },
        rate_badge: "1.50x",
      },
      {
        id: "auto",
        display_name: "auto",
        context_window: 1000000,
        input_modalities: ["text", "image"],
        output_modalities: ["text"],
        protocol: { type: "openai_chat_completions" },
        reasoning: { default: "high", levels: [] },
      },
    ],
  }
  const list = catalogOf(live)
  assert.equal(list.length, 2, "the top-level data array is the list")
  const opus = list.find((m) => m.id === "claude-opus-5")
  assert.equal(opus.context, 1000000)
  assert.deepEqual(opus.input, ["text"])
  assert.equal(opus.protocol, "anthropic_messages")
  assert.equal(opus.reasoning, true, "a reasoning object is reasoning: the vendor states levels, not a boolean")
  const auto = list.find((m) => m.id === "auto")
  assert.deepEqual(auto.input, ["text", "image"], "images survive")
  assert.equal(auto.protocol, "openai_chat_completions")

  // and the same list builds the same models through the provider path
  const m = modelOf(opus)
  assert.equal(m.provider.npm, "@ai-sdk/anthropic", "the anthropic model keeps its own SDK")
  assert.equal(m.attachment, false, "no image modality, no attachment")
  assert.equal(modelOf(auto).attachment, true)
})

test("the models hook is handed and answers the top-level catalog shape", async () => {
  // The host hands the hook the whole provider; the vendor answers with a
  // top-level {object:"list", data:[…]} (measured 2026-10-29). Fixtures in
  // the nested {catalog:{data}} shape would let a parser that only reads the
  // nested one pass while production falls back to the embedded list.
  const p = await CodarPlugin()
  const given = { id: "codar", models: { "deepseek-v4.1-flash": modelOf({ id: "deepseek-v4.1-flash" }) } }
  const fresh = await withFetch(
    {
      "/v1/codar/models": {
        body: { object: "list", schema_version: 1, config_version: 7, data: [{ id: "new-model", display_name: "New", context_window: 2000, input_modalities: ["text"], output_modalities: ["text"], protocol: { type: "openai_chat_completions" } }] },
      },
    },
    async () => p.provider.models(given, { auth: await auth() }),
  )
  assert.deepEqual(Object.keys(fresh), ["new-model"], "the live list replaces the embedded one")
  assert.equal(fresh[Symbol.for("magpie.fellBack")], undefined, "and is not marked as a fallback")
})

test("a scan of a thousand records builds the key's views once, not once per field", async () => {
  // The derived views of the key (its folded form, its windows, its encodings)
  // are what every scrubber asks for, and a catalog scan asks ten times per
  // record. The memo that answers them was written on 2026-12-13 for exactly
  // this — and it was dead code from the start: the `return` that built the
  // views sat above the assignment that stored them, so nothing was ever
  // stored and every field rebuilt them (measured 2026-12-17: 500 records
  // cost 528 ms before the fix and 299 ms after, and the 2000-record ceiling
  // 1 588 ms against 713 ms). No test measured it, so it stayed broken for
  // four days, and the shape of the cost says why a number belongs in the
  // test: a scan asks per field, so the loss grows with the vendor's list (min
  // of fifteen runs, 2026-12-17: 500 records 250 ms -> 148 ms, the
  // 2000-record ceiling 904 ms -> 462 ms, 23 records 12 ms -> 8 ms).
  //
  // The counter is what makes this checkable: it counts the builds, not the
  // asks, so a scan that asks ten thousand times and builds once is
  // distinguishable from one that rebuilds every time. It also pins the
  // memory's lifetime: the views are dropped when the turn ends, so the next
  // scan builds them again rather than keeping the key alive in the module.
  const { readingsBuilt } = testables
  const rows = Array.from({ length: 1000 }, (_, i) => ({
    id: `model-${i}-chat`,
    display_name: `Model ${i} for translation and rewriting`,
    context_window: 1000000,
    protocol: { type: "openai_chat_completions" },
  }))
  const before = readingsBuilt()
  catalogOf({ code: 200, data: rows }, TOKEN)
  const first = readingsBuilt() - before
  assert.equal(first, 1, `a scan of a thousand records built the views ${first} times`)
  // the same turn: the second scan reads the same views
  const again = readingsBuilt()
  catalogOf({ code: 200, data: rows }, TOKEN)
  assert.equal(readingsBuilt() - again, 0, "a second scan in the same turn rebuilt them")
  // the next turn: they are dropped, so the key does not live in the module
  await new Promise((resolve) => setImmediate(resolve))
  const after = readingsBuilt()
  catalogOf({ code: 200, data: rows }, TOKEN)
  assert.equal(readingsBuilt() - after, 1, "the views outlived the turn that built them")
})

test("a catalog larger than the wire allows is cut, not handed to the host", { timeout: 120_000 }, async () => {
  // The budget is the point: 5000 vendor records through catalogOf is real work
  // (measured 846 ms before the readings memo came back, 278 ms after), and
  // Bun's 5 s default ran out under a machine packing tarballs at the same time
  // (2026-12-14). The bound here is the test's own, not the code's.
  // The host passes a hook's answer to Go as one JSON line and kills the
  // whole plugin host past 32 MiB (host.go maxWireLine) — every plugin in
  // it, not just this one. A vendor answering with an unbounded list must
  // not be able to take the host down with data.
  const many = Array.from({ length: 5000 }, (_, i) => ({ id: `m${i}`, display_name: `M${i}`, protocol: { type: "openai_chat_completions" } }))
  const list = catalogOf({ object: "list", data: many })
  assert.equal(list.length, 2000, "the list is capped")
  const p = await CodarPlugin()
  const fresh = await withFetch(
    { "/v1/codar/models": { body: { object: "list", data: many } } },
    async () => p.provider.models({ models: {} }, { auth: await auth() }),
  )
  assert.equal(Object.keys(fresh).length, 2000)
})

test("a balance that is not a number fails the read instead of becoming 0", async () => {
  // Number(" ") is 0, Number([]) is 0, Number(true) is 1. A fabricated 0 is
  // a balance the account does not have, and routing reads it as spent.
  const p = await CodarPlugin()
  for (const bad of [{ code: 200, token: " ", agent_token: null }, { code: 200 }, { code: 200, token: [], agent_token: null }]) {
    const u = await withFetch(
      {
        "/v1/gettoken": { body: bad },
        "/v1/daily-sign/status": { body: { code: 200, data: { isSigned: true, retry_after: 60 } } },
        "/api/codar/activities/mine": { body: { code: 200, data: [] } },
      },
      async () => p.auth.usage(auth),
    )
    assert.ok(u.error, `a body of ${JSON.stringify(bad)} is a read that failed, not a balance of 0`)
  }
  // and a numeric string still reads as the number it says
  const u = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: "2348", agent_token: "0" } },
      "/v1/daily-sign/status": { body: { code: 200, data: { isSigned: true, retry_after: 60 } } },
      "/api/codar/activities/mine": { body: { code: 200, data: [] } },
    },
    async () => p.auth.usage(auth),
  )
  assert.match(u.balance, /2348/)
})

test("isSigned as the string \"false\" is not read as signed", async () => {
  // Boolean("false") is true: a vendor that switches to string flags would
  // show an unclaimed day as claimed, and the claim window would say the
  // user already has it.
  const p = await CodarPlugin()
  const u = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 1, agent_token: 0 } },
      "/v1/daily-sign/status": { body: { code: 200, data: { isSigned: "false", retry_after: 60 } } },
      "/api/codar/activities/mine": { body: { code: 200, data: [] } },
    },
    async () => p.auth.usage(auth),
  )
  const win = u.windows.find((w) => w.name === "每日签到")
  assert.match(win.display, /还没领/)
})

test("a payload-only or space-split echo of the token is still cut", async () => {
  // A server that quotes back part of the credential — the payload alone,
  // or the token with a space spliced in (even inside a segment, where the
  // shape alone would leave the halves behind) — used to leave it on the
  // card.
  const jwt = mkToken({ username: "user_1", exp: Math.floor(Date.now() / 1000) + 3600 })
  const [header, payload, sig] = jwt.split(".")
  const boom = (msg) => Object.assign(new Error(msg), {})
  const p = await CodarPlugin()
  for (const echoed of [
    `${header}.${payload}`,
    `${header} ${payload}.${sig}`,
    `${header.slice(0, 4)} ${header.slice(4)}.${payload}.${sig}`,
    jwt.slice(0, 40),
  ]) {
    const r = await p.auth.checkin(async () => {
      throw boom(`bad key ${echoed}`)
    })
    assert.doesNotMatch(r.message, /eyJ[\w-]{10,}|eqJ|yJh|\s{2}/, `"${echoed.slice(0, 20)}…" does not reach the card`)
    assert.match(r.message, /…/)
  }
})

test("a vendor string with a bidi override or a zero-width space is cleaned", () => {
  const list = catalogOf({
    data: [
      { id: "ok", display_name: "Fine\u202eName\u200b", protocol: { type: "openai_chat_completions" } },
      { id: "bad\u202eid", display_name: "Bad", protocol: { type: "openai_chat_completions" } },
    ],
  })
  assert.deepEqual(list.map((m) => m.id), ["ok"], "an id with a bidi override in it is not an id a request can ask for")
  // The name is not drawn as one clean line: the shape pass folds the override
  // to a space, so a name carrying an invisible separator is the folded-credential
  // shape the catalog gate refuses, and it falls back to the id — which is what
  // catalogOf with a key has always done with the same body (2026-12-24 review:
  // the keyless reader kept 「Fine Name」 while the keyed one cut it, so the
  // generator's fallback list named a model the live list would not)
  assert.equal(list[0].name, "ok", "the name is cut the way the keyed reader cuts it")
})

test("the usage account name is cleaned like every other vendor string", async () => {
  const p = await CodarPlugin()
  const odd = mkToken({ username: "user\u202e_1", exp: Math.floor(Date.now() / 1000) + 3600 })
  const u = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 1, agent_token: 0 } },
      "/v1/daily-sign/status": { body: { code: 200, data: { isSigned: true, retry_after: 60 } } },
      "/api/codar/activities/mine": { body: { code: 200, data: [] } },
    },
    async () => p.auth.usage(async () => ({ type: "api", key: odd })),
  )
  assert.equal(u.user, "user _1", "a bidi override never reaches the card")
})

test("the config hook keeps a provider-level api and npm the user set", async () => {
  // The config hook runs on every start. Writing ours over the user's
  // proxy address would silently undo it — the same rule the name follows.
  const p = await CodarPlugin()
  const config = { provider: { codar: { api: "https://my-proxy.example/v1", npm: "@ai-sdk/custom" } } }
  await p.config(config)
  assert.equal(config.provider.codar.api, "https://my-proxy.example/v1", "the user's api is left alone")
  assert.equal(config.provider.codar.npm, "@ai-sdk/custom", "and so is the user's npm")
  assert.equal(config.provider.codar.name, "科搭 Codar", "the default name still fills in when none was set")
})

test("the config hook fills in api and npm when the user set none", async () => {
  const p = await CodarPlugin()
  const config = {}
  await p.config(config)
  assert.equal(config.provider.codar.api, "https://api.claw.speedai.com/v1")
  assert.equal(config.provider.codar.npm, "@ai-sdk/openai-compatible")
})

test("a vendor answering with a pile of activities is cut to what a card holds", async () => {
  // Each running activity becomes a window in the one JSON line the host
  // passes to Go; an unbounded pile is the usage-side of the same 32 MiB
  // limit the catalog has to respect.
  const until = Math.floor(Date.now() / 1000) + 3600
  const many = Array.from({ length: 500 }, (_, i) => ({ status: "active", free_until: until, remaining_quota: null, model_ids: [`m${i}`] }))
  const p = await CodarPlugin()
  const u = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 1, agent_token: 0 } },
      "/v1/daily-sign/status": { body: { code: 200, data: { isSigned: true, retry_after: 60 } } },
      "/api/codar/activities/mine": { body: { code: 200, data: many } },
    },
    async () => p.auth.usage(auth),
  )
  const free = u.windows.filter((w) => w.name.startsWith("免费模型"))
  assert.equal(free.length, 20, "twenty windows, not five hundred")
})

test("a token split by two spaces or a CRLF is cut like any other", async () => {
  // The shape used to allow one whitespace character between chunks, so a
  // double space — or a CRLF, which controlChars turns into exactly two
  // spaces — left the payload tail and the whole signature on the card.
  const jwt = mkToken({ username: "user_1", exp: Math.floor(Date.now() / 1000) + 3600 })
  const [, payload, sig] = jwt.split(".")
  const p = await CodarPlugin()
  for (const echoed of [`${jwt.slice(0, 45)}  ${jwt.slice(45)}`, `${jwt.slice(0, 30)}\r\n${jwt.slice(30)}`]) {
    const r = await p.auth.checkin(async () => {
      throw new Error(`bad key ${echoed}`)
    })
    assert.doesNotMatch(r.message, new RegExp(payload.slice(0, 12)), "no payload tail reaches the card")
    assert.doesNotMatch(r.message, new RegExp(`${sig.slice(0, 3)}`), "and no signature")
    assert.match(r.message, /…/)
  }
})

test("a check-in wait no number can say is left out, not said as Infinity", async () => {
  // retry_after: 1e999 is valid JSON and parses to Infinity; "can claim again
  // in Infinity days" is not a thing a card should say.
  const p = await CodarPlugin()
  const r = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
      "/v1/daily-sign": () => new Response('{"code":400,"message":"24小时内仅可领取一次","data":{"retry_after":1e999}}', { status: 200, headers: { "Content-Type": "application/json" } }),
    },
    async () => p.auth.checkin(auth),
  )
  assert.equal(r.outcome, "done")
  assert.doesNotMatch(r.message, /Infinity|NaN/)
  assert.equal(r.message, "今天已领", "the wait is left out, the claim is still said")
})

test("an activity whose numbers are not finite says no share, not Infinity", async () => {
  const until = Math.floor(Date.now() / 1000) + 3600
  const p = await CodarPlugin()
  const u = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 1, agent_token: 0 } },
      "/v1/daily-sign/status": { body: { code: 200, data: { isSigned: true, retry_after: 60 } } },
      "/api/codar/activities/mine": () => new Response(JSON.stringify({ code: 200, data: [{ status: "active", free_until: until, remaining_quota: 10, user_quota_limit: Infinity, model_ids: ["a"] }] }).replace("null", "1e999"), { status: 200, headers: { "Content-Type": "application/json" } }),
    },
    async () => p.auth.usage(auth),
  )
  const free = u.windows.find((w) => w.name.startsWith("免费模型"))
  assert.ok(free, "the activity is still drawn")
  assert.doesNotMatch(free.display, /Infinity|NaN/, "the card says a usable thing")
  assert.equal(free.used, undefined, "no share invented from numbers nobody can use — and 'no share' is not the number 0")
})

test("a claim row whose time no calendar can state carries no resetsAt, not 1970", async () => {
  // host.js's when(0) is "1970-01-01T00:00:00.000Z", not "not said": a window
  // that computes its time as 0 draws the epoch on the card. retry_after
  // 1e308 is finite, so every "> 0" check passed it, while ×1000 overflowed
  // to Infinity — and safeTime turns that into 0.
  const p = await CodarPlugin()
  const u = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
      "/v1/daily-sign/status": () => new Response('{"code":200,"data":{"isSigned":true,"retry_after":1e308}}', { status: 200, headers: { "Content-Type": "application/json" } }),
      "/api/codar/activities/mine": { body: { code: 200, data: [] } },
    },
    async () => p.auth.usage(auth),
  )
  const sign = u.windows.find((w) => w.name === "每日签到")
  assert.ok(sign, "the claim row is still there")
  assert.equal("resetsAt" in sign, false, "with no time, rather than the epoch")
  assert.equal(sign.display, "今天已领", "and a text a card can show")
})

test("an activity whose end no calendar can state carries no resetsAt, not 1970", async () => {
  // Two ways an end time cannot be written down, and one that can. 1e999 is
  // valid JSON that reads as Infinity; 316224000000 seconds is about the year
  // 12000, a real number a calendar cannot spell. Both pass the vendor app's
  // own rule (a free_until in the future), and neither may reach the card as
  // a time — the epoch (when(0)) or a rounded 9999-12-31 are both dates the
  // vendor never stated. A year-9999 end is a real instant and is drawn.
  const p = await CodarPlugin()
  // the body is written as text: JSON.stringify turns 1e999 into null, and
  // the point of that case is a body that really says Infinity
  const read = async (freeUntilText) =>
    withFetch(
      {
        "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
        "/v1/daily-sign/status": { body: { code: 200, data: { isSigned: true, retry_after: 3600 } } },
        "/api/codar/activities/mine": () =>
          new Response(`{"code":200,"data":[{"status":"active","free_until":${freeUntilText},"remaining_quota":null,"model_ids":["a"]}]}`, { status: 200, headers: { "Content-Type": "application/json" } }),
      },
      async () => p.auth.usage(auth),
    )
  const far = (await read("316224000000")).windows.find((w) => w.name.startsWith("免费模型"))
  assert.ok(far, "an activity ending in the year 12000 is still reported: it is running")
  assert.equal("resetsAt" in far, false, "but a date no calendar can spell is not handed on")

  const beyond = (await read("1e999")).windows.find((w) => w.name.startsWith("免费模型"))
  assert.ok(beyond, "and so is one whose end reads as Infinity")
  assert.equal("resetsAt" in beyond, false, "without a reset time the host would draw as 1970")
  assert.equal(beyond.display, "免费使用中（不限量）")

  const last = (await read("253402300799")).windows.find((w) => w.name.startsWith("免费模型"))
  assert.equal(last.resetsAt, 253402300799000, "the last instant both ends accept is a time, and is said")
})

test("a context window that is not a positive number is read as not stated", () => {
  const list = catalogOf({
    data: [
      { id: "neg", context_window: -5, protocol: { type: "openai_chat_completions" } },
      { id: "inf", context_window: 1e999, protocol: { type: "openai_chat_completions" } },
      { id: "ok", context_window: 200000, protocol: { type: "openai_chat_completions" } },
    ],
  })
  const by = (id) => list.find((m) => m.id === id)
  assert.equal(by("neg").context, 0, "a negative window is not a size")
  assert.equal(by("inf").context, 0, "nor is an infinite one")
  assert.equal(by("ok").context, 200000)
  assert.equal(modelOf({ id: "neg", context: -5 }).limit.context, 0, "and the same on the model path")
})

test("the config hook merges a user's model override field by field", async () => {
  // A shallow merge replaced the whole entry: a user who only set a model's
  // name lost provider.npm with it, and a Claude model went out over the
  // chat protocol.
  const p = await CodarPlugin()
  const config = { provider: { codar: { models: { [ANTHROPIC_ID]: { name: "我的名字" } } } } }
  await p.config(config)
  const m = config.provider.codar.models[ANTHROPIC_ID]
  assert.equal(m.name, "我的名字", "the user's field wins")
  assert.equal(m.provider?.npm, "@ai-sdk/anthropic", "and the catalog's own fields stay")
  assert.ok(m.api?.url, "including the api entry")
})

test("a nested override keeps the catalog's fields beside it, as the host reads them", async () => {
  // The top-level merge kept the catalog's fields, but one level down it was
  // still a replacement: `{ provider: { api } }` dropped provider.npm, and
  // host.js's info() — m.provider?.npm ?? cfg.npm ?? … — then gave the Claude
  // model the provider-level openai-compatible, so it went out over the chat
  // protocol; `{ limit: { output } }` dropped the context window the same way.
  const p = await CodarPlugin()
  const config = {
    provider: {
      codar: {
        models: {
          [ANTHROPIC_ID]: { provider: { api: "https://proxy.example/v1" } },
          [LISTED_ID]: { limit: { output: 4096 } },
        },
      },
    },
  }
  await p.config(config)
  const opus = config.provider.codar.models[ANTHROPIC_ID]
  assert.equal(opus.provider.api, "https://proxy.example/v1", "the address the user set")
  assert.equal(opus.provider.npm, "@ai-sdk/anthropic", "and the SDK that address still needs")
  assert.equal(opus.limit.context, 1000000, "the catalog's limit is untouched")
  const glm = config.provider.codar.models[LISTED_ID]
  assert.equal(glm.limit.output, 4096, "the ceiling the user set")
  const listed = CATALOG.find((m) => m.id === LISTED_ID)
  assert.equal(glm.limit.context, listed.context, "beside the context window the catalog stated")
  assert.equal(glm.provider.npm, "@ai-sdk/openai-compatible", "and the model's own SDK")
})

test("a value that is not a map is taken as the user wrote it", () => {
  // The merge goes into maps only: a list (modalities.input, variants) or a
  // primitive is a value the user replaced, not a map to fold into ours.
  const ours = { modalities: { input: ["text", "image"], output: ["text"] }, name: "a", variants: ["low", "high"] }
  const merged = mergeModel(ours, { modalities: { input: ["text"] }, name: "b", variants: [] })
  assert.deepEqual(merged.modalities, { input: ["text"], output: ["text"] }, "the list is replaced, its sibling map field kept")
  assert.equal(merged.name, "b")
  assert.deepEqual(merged.variants, [], "an empty list is the user's answer, not a missing one")
  assert.equal(ours.name, "a", "the catalog's own entry is not changed")
})

test("a model override never writes the magic keys every object shares", () => {
  // A hand-written plugins.json entry is parsed from JSON, which can carry
  // keys that do not belong to a model: `__proto__` written onto an object
  // sets its prototype instead of a field — so a hostile or fat-fingered
  // entry would put inherited getters under m.name/m.provider through the
  // share from Object.prototype — and `constructor`/`toString` would ride
  // along as own keys the host copies into the model it lists. No model has
  // a field by any of those names, so each is simply dropped.
  const ours = { name: "ours", provider: { npm: "@ai-sdk/anthropic" } }
  const entry = JSON.parse('{"__proto__": {"name": "hijacked", "provider": {"npm": "evil"}}, "constructor": {"polluted": true}, "name": "x"}')
  const merged = mergeModel(ours, entry)
  assert.equal(Object.getPrototypeOf(merged), Object.prototype, "the merged entry's prototype is untouched")
  assert.equal(merged.constructor, Object, "the constructor key is not spliced in as an own key")
  assert.equal(merged.name, "x", "the real name the user wrote wins")
  assert.equal(merged.provider.npm, "@ai-sdk/anthropic", "and the catalog's provider survives")
  assert.equal(({}).name, undefined, "not a single object in the process is affected")
})

test("a model entry that is not an object is dropped, not handed to the host", async () => {
  // host.js's info() reads every config model's own id and provider while it
  // builds the provider's row; a null entry throws inside the Promise.all
  // that builds every provider, so one broken line took the whole provider
  // list down — not just that model. A model is a plain object; null, a
  // string, a number or an array is not one, and an array is not a map.
  const p = await CodarPlugin()
  // four catalog ids, asked of the catalog: the test is about the broken
  // entries, not about which names the vendor serves this month
  const chat = CATALOG.filter((m) => m.protocol !== "anthropic_messages").map((m) => m.id)
  const [a, b, c] = [chat[0], chat[1], chat[2]]
  const config = {
    provider: {
      codar: {
        models: {
          [ANTHROPIC_ID]: null,
          [a]: "not a model",
          [b]: 7,
          [c]: ["not", "a", "model"],
          "my-own": { id: "my-own", name: "Mine" },
        },
      },
    },
  }
  await p.config(config)
  const models = config.provider.codar.models
  for (const id of [ANTHROPIC_ID, a, b, c]) {
    assert.equal(models[id]?.id, id, `${id} is the catalog's own entry, not the broken one`)
    assert.ok(models[id].provider?.npm, `${id} still carries the fields the host reads`)
  }
  assert.equal(models["my-own"].name, "Mine", "a model of the user's own is kept")
  assert.equal(Object.keys(models).length, CATALOG.length + 1, "the whole catalog and the user's one")

  const other = { provider: { codar: { models: [{ id: "x" }] } } }
  await p.config(other)
  assert.equal(Object.keys(other.provider.codar.models).length, CATALOG.length, "an array of models is no model map")
})

test("a points answer whose code is not 200 is a refusal, not a balance of 0", async () => {
  // The vendor's own client refuses any answer whose code is a number other
  // than 200 before it reads the balances (app.asar's ft: Number(e.code),
  // finite and not 200, throws). Read only as ">= 400 is an error", a
// refusal spelled {code: 1, token: 0} came out as the vendor's words, and routing took
  // the account for spent.
  const p = await CodarPlugin()
  for (const bad of [{ code: 1, token: 0 }, { code: 0, token: 0 }]) {
    const u = await withFetch(
      {
        "/v1/gettoken": { body: bad },
        "/v1/daily-sign/status": { body: { code: 200, data: { isSigned: true, retry_after: 60 } } },
        "/api/codar/activities/mine": { body: { code: 200, data: [] } },
      },
      async () => p.auth.usage(auth),
    )
    assert.ok(u.error, `a body of ${JSON.stringify(bad)} is a read that failed, not a balance of 0`)
    assert.equal(u.windows, undefined, "and no card is drawn from it")
  }
  // the check-in still claims; an unreadable balance is no credit, not a zero
  const r = await withFetch(
    {
      "/v1/gettoken": { body: { code: 1, token: 0 } },
      "/v1/daily-sign": { body: { code: 200, message: "Success" } },
    },
    async () => p.auth.checkin(auth),
  )
  assert.equal(r.outcome, "claimed")
  // an unreadable balance is never stated as a credit: 0 would say the claim
  // gained nothing, which is not what an unreadable read knows
  assert.equal(r.credit, undefined)
})

test("the balances are read from data when the vendor wraps them, as its client does", async () => {
  // The vendor's client unwraps `data` when it is an object (app.asar's Gt)
  // before reading the balances. The live body is flat, but a wrapped one
  // used to read as "no balance at all" — an error card over a real account.
  const p = await CodarPlugin()
  const u = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, data: { token: 7, agent_token: 3 } } },
      "/v1/daily-sign/status": { body: { code: 200, data: { isSigned: true, retry_after: 60 } } },
      "/api/codar/activities/mine": { body: { code: 200, data: [] } },
    },
    async () => p.auth.usage(auth),
  )
  const wallet = u.windows.find((w) => w.name === "点数余额")
  assert.equal(wallet.balance, 7, "the wrapped figure is the balance")
  assert.match(u.balance, /7 点/)
  assert.match(u.balance, /Agent 3 点/)
})

test("a claim state the vendor refused is not drawn as claimable", async () => {
  // The vendor's client refuses a status answer with a numeric code other
  // than 200 (app.asar's b0: ft before um) and reads nothing from it.
  // Drawn from data alone, {code: 500, data: {isSigned: false}} said "can
  // claim now" — an offer the vendor would have refused.
  const p = await CodarPlugin()
  const u = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
      "/v1/daily-sign/status": { body: { code: 500, message: "获取签到状态失败，请稍后重试", data: { isSigned: false, retry_after: 60 } } },
      "/api/codar/activities/mine": { body: { code: 200, data: [] } },
    },
    async () => p.auth.usage(auth),
  )
  assert.equal(u.windows.find((w) => w.name === "每日签到"), undefined, "a refused answer draws no claim row")
  assert.ok(u.windows.find((w) => w.name === "点数余额"), "the points still show")
})

test("the day stated open in words is not drawn as claimed", async () => {
  // The row used to be drawn from the four boolean spellings alone, so
  // `{isSigned:true, message:"今天还没有签到"}` said 今天已领 on the card while the
  // check-in, asked the same sentence through the shared list, answered `failed`
  // (2026-12-24 re-review: two readers, one question). The claim sentence still
  // outranks the denial, and an aside about another day does not open this one.
  const p = await CodarPlugin()
  const row = async (body) => {
    const u = await withFetch(
      {
        "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
        "/v1/daily-sign/status": { body },
        "/api/codar/activities/mine": { body: { code: 200, data: [] } },
      },
      async () => p.auth.usage(auth),
    )
    return u.windows.find((w) => w.name === "每日签到")?.display ?? null
  }
  assert.match(await row({ code: 200, data: { isSigned: true }, message: "今天还没有签到" }), /还没领/, "the words open the day")
  assert.match(await row({ code: 200, data: { isSigned: true, has_signed: true }, msg: "尚未领取" }), /还没领/, "under another spelling and field")
  assert.match(await row({ code: 200, data: { isSigned: true }, message: "签到未开始" }), /还没领/, "a window that has not opened is not a claimed day")
  assert.equal(await row({ code: 200, data: { isSigned: true }, message: "今天已签到" }), "今天已领", "a claimed day states itself")
  assert.equal(await row({ code: 200, data: { isSigned: true }, message: "今天已签到，昨天还没签到" }), "今天已领", "the day's claim outranks a clause about another day")
  assert.equal(await row({ code: 200, data: { isSigned: false }, message: "今天已领取" }), "今天已领", "the day's own claim outranks the boolean")
  assert.equal(await row({ code: 200, data: { isSigned: false }, message: "昨天已签到" }), "今天还没领，现在可以领", "a claim about another day is not this day's")
  assert.equal(await row({ code: 200, data: { isSigned: false }, message: "活动奖励已领取" }), "今天还没领，现在可以领", "a reward claimed is not the day claimed")
  assert.equal(await row({ code: 200, data: { isSigned: false } }), "今天还没领，现在可以领", "a stated false is still no words needed")
  // the same disclaimed condition words the check-in now reads as asides: one
  // question, one answer (2026-12-25 review — before the tiers split, each of these
  // bodies drew 今天已领 here while check-in answered `failed` for it)
  assert.equal(await row({ code: 200, data: { isSigned: true }, message: "签到成功，无效时段不计入" }), "今天已领", "an aside about 无效 does not open the day")
  assert.equal(await row({ code: 200, data: { isSigned: true }, message: "签到成功，未触发风控" }), "今天已领", "a negated 风控 is not a refusal")
  assert.equal(await row({ code: 200, data: { isSigned: true }, message: "今日已签到，频率限制未命中" }), "今天已领", "a rate limit that did not hit is not a refusal")
  assert.equal(await row({ code: 200, data: { isSigned: true }, message: "Checked in done, maintenance ended." }), "今天已领", "the same in English")
  // where a claim sentence and a denial share the body, the claim is what the row
  // shows — the ordering inside dayOpenSaid, pinned nowhere else (2026-12-25 review:
  // dropping its !ALREADY_CLAIMED guard flipped this row and left the whole
  // check-in table green)
  assert.equal(await row({ code: 200, data: { isSigned: true }, message: "今天已签到，今天还没有领取" }), "今天已领", "a denial beside the day's claim does not flip the row")
  // and a refusal in the body silences the prose in both directions: the row keeps
  // the state field and does not let a sentence move it (the check-in refuses the
  // same body outright)
  assert.notEqual(await row({ code: 200, data: { isSigned: false }, message: "今天已领取，系统繁忙" }), "今天已领", "a claim sentence beside a refusal does not draw 已领")
  // the ordering the hook uses, in the row: a denial first does not cancel the claim
  // that follows it, and a claim written in English or in the card's own bare 领 is
  // still a claim (2026-12-25 review: the row vetoed DAY_CLAIMED on ANY denial in the
  // sentence, so these three drew 还没领 while check-in answered `done` for the body)
  assert.equal(await row({ code: 200, data: { isSigned: false }, message: "今天还没有领取，今天已签到" }), "今天已领", "the claim after the denial is still the day's claim")
  assert.equal(await row({ code: 200, data: { isSigned: false }, message: "Already signed today" }), "今天已领", "the claim in English outranks a false boolean")
  assert.equal(await row({ code: 200, data: { isSigned: false }, message: "今日已领" }), "今天已领", "the card's own short wording counts as the claim")
  assert.match(await row({ code: 200, data: { code: "already_claimed", isSigned: false, message: "今天还没有领取", retry_after: 3600 } }), /今天已领/, "a claim stated by code is what the row shows")
  assert.equal(await row({ code: 200, message: "今天还没有签到" }), null, "a body that names no state still draws no row")
})

test("the check-in and the card read the day's claim off one list", async () => {
  // Not a table of two assertions that happen to agree: the row's reader and the hook's
  // reader share one core — CLAIM_DAY, the wording that says *this day* landed — and both
  // ask the same negation walk (negatedAt, moved out of the hook into lib/internal.mjs),
  // so a sentence cannot be claimed for the card and open for the check-in. Each earlier
  // round found its own hole in the pair — 「今日已领」, 「已经领取过了」, 「Today is claimed.」,
  // 「I haven't checked in today」 — and each time the fix was another row in a table that
  // could not stop the next one (2026-12-26 reviews: this test is the structural answer).
  // The hook additionally reads CLAIM_RULE (a cap stated as a rule) and the row must not:
  // asserted separately below, because there the two answers are *meant* to differ.
  // A body that states *neither* direction is not in this corpus on purpose: there the
  // hook settles the day on its 200 while the row follows the vendor's state field, which
  // are two different questions (pinned by the day-open rows above).
  const p = await CodarPlugin()
  const row = async (body) => {
    const u = await withFetch(
      {
        "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
        "/v1/daily-sign/status": { body },
        "/api/codar/activities/mine": { body: { code: 200, data: [] } },
      },
      async () => p.auth.usage(auth),
    )
    return u.windows.find((w) => w.name === "每日签到")?.display ?? null
  }
  const settled = (outcome) => outcome === "done" || outcome === "claimed"
  for (const message of [
    "今日已领",
    "今日已领了",
    "今天已领完",
    "今天已经领过了",
    "已经领取过了",
    "今日已打卡",
    "今日已签到",
    "本次已领取",
    "Today is claimed.",
    "Claimed already",
    "Claimed today",
    "Already checked in",
    "今天还没有领取",
    "尚未,今日已领",
    // the negation walk's window stops at the ideographic comma and at an opening bracket,
    // as the state windows do: the same sentence read two ways with two commas (2026-12-27 review)
    "尚未、今日已领",
    "未领取.今日已领",
    "未确认,今日已领",
    // a claim the sentence then takes back is an open day on *both* readers: the hook asked
    // it of negatedDayClaim and the card did not, so isSigned:true drew 今天已领 beside a
    // check-in that answered failed (2026-12-27 re-review)
    "没有今日已签到",
    "not 今日已签到",
    "not 10.0 今日已签到",
    "签到成功，未开启《限流》，本次已被拦截",
    "今日未签到",
    "尚未领取",
    "Not claimed today.",
    "Today wasn't claimed",
    "今天未领完",
    // a negated cap in front of a stated day: the row's scan reads the day, and the
    // hook has to as well (2026-12-27 re-review — it took the bare first match, so the
    // negated 「不能重复领取」 answered the whole body and magpie re-asked a claimed day)
    "不能重复领取，今日已领",
    "不可重复签到，今天已领了",
    // a bare cap beside the day's own open clause: the vendor's first clause wins, on
    // both readers (2026-12-27 re-review)
    "今日未签到，每日仅可领取一次",
    // the day's question answered in the next sentence, beside isSigned:true
    "Signed in today? Not yet.",
    // a day stated open with the account as its subject
    "你还没有签到",
  ]) {
    const body = { code: 200, data: { isSigned: false }, message }
    const r = await withFetch(
      {
        "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
        "/v1/daily-sign": { body: { ...body, data: { isSigned: false } } },
      },
      async () => p.auth.checkin(auth),
    )
    const drawn = await row(body)
    assert.equal(
      settled(r.outcome),
      /今天已领/.test(String(drawn ?? "")),
      `one list, one answer for ${JSON.stringify(message)}: check-in ${r.outcome}, row ${JSON.stringify(drawn)}`,
    )
    // agreement is not direction: a body that says nothing to either reader passes the
    // test above, so what these sentences mean is pinned by name where no other test does it
    // (2026-12-27 review — the three the other tables already answer are left out)
    const want = {
      "今日未签到，每日仅可领取一次": "failed",
      "尚未、今日已领": "done",
      "未领取.今日已领": "done",
      "不可重复签到，今天已领了": "done",
    }[message]
    if (want) assert.equal(r.outcome, want, `${message} settles the day ${want}`)
  }
  // Agreement is not the whole claim: the direction has to be right too. A negation in the
  // clause *before* a half-width comma must not reach the claim written after it, which is
  // the shape the shared walk's window used to cross (2026-12-26 re-review: 「尚未,今日已领」
  // settled the card and denied the day to the hook — both readings agreeable, one wrong).
  for (const message of ["尚未,今日已领", "未确认,今日已领"]) {
    const body = { code: 200, data: { isSigned: false }, message }
    const r = await withFetch(
      {
        "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
        "/v1/daily-sign": { body: { ...body, data: { isSigned: false } } },
      },
      async () => p.auth.checkin(auth),
    )
    const drawn = await row(body)
    assert.equal(r.outcome, "done", `${JSON.stringify(message)}: the day's own clause claims it (${r.outcome})`)
    assert.match(String(drawn ?? ""), /今天已领/, `${JSON.stringify(message)}: and the row says so`)
  }
})

test("a cap stated as a rule settles the attempt, not the card", async () => {
  // The split the parity test above does not cover, and must not: a cap written as a rule
  // settles the check-in (another attempt today cannot land either way) while the card's
  // row follows the vendor's state field, because the sentence says nothing about whether
  // today landed. Reading 今天已领 out of 「今日未签到，每日仅可领取一次」 — where the body's own
  // `isSigned` is false and its own first clause says 未签到 — tells the person the reward
  // is in when the vendor says it is not (2026-12-26 review).
  const p = await CodarPlugin()
  for (const message of [
    "24小时内仅可领取一次",
    "每日仅可领取一次",
    "重复签到不加分",
    // the same rule with 不能 rather than 请勿: the 不 denies the *rule*, not the day, and
    // reading it as 「今天还没领」 made magpie re-ask a capped attempt forever
    // (2026-12-27 re-review)
    "不能重复领取",
    "不能重复签到",
    "You can only claim once every 24 hours",
  ]) {
    const body = { code: 200, data: { isSigned: false }, message }
    const r = await withFetch(
      {
        "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
        "/v1/daily-sign": { body },
      },
      async () => p.auth.checkin(auth),
    )
    const u = await withFetch(
      {
        "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
        "/v1/daily-sign/status": { body },
        "/api/codar/activities/mine": { body: { code: 200, data: [] } },
      },
      async () => p.auth.usage(auth),
    )
    const drawn = u.windows.find((w) => w.name === "每日签到")?.display ?? ""
    assert.equal(r.outcome, "done", `${message}: the attempt is capped, asking again changes nothing`)
    assert.match(drawn, /还没领|现在可以领/, `${message}: the row answers the state field, not the rule`)
  }
  // and the rule written beside a success word is that attempt landing, not a cap alone
  const landed = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
      "/v1/daily-sign": { body: { code: 200, data: { isSigned: false }, message: "签到成功，每日仅可领取一次" } },
    },
    async () => p.auth.checkin(auth),
  )
  assert.equal(landed.outcome, "claimed", "a success beside the rule is the day landing")
  // and the same rule read the other way round: the cap spoken first speaks for the day,
  // the way 「请勿重复领取，签到成功」 already does (2026-12-27 re-review: noted because the
  // negated spelling now reaches that order too, and the success word loses its credit)
  const capFirst = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
      "/v1/daily-sign": {
        body: { code: 200, data: { isSigned: false, points: 50, retry_after: 3600 }, message: "不能重复领取，签到成功" },
      },
    },
    async () => p.auth.checkin(auth),
  )
  assert.equal(capFirst.outcome, "done", "the cap comes first, so the day is settled")
})

test("a wait the vendor spelled as a boolean or an array is not a wait", async () => {
  // Number(true) is 1 and Number([3600]) is 3600, so a boolean retry_after
// was said as the vendor's words and an array as an hour. The vendor's own
  // client takes a number or a string that says one (app.asar's Po).
  assert.equal(humanSecs(true), "", "a boolean is not a number of seconds")
  assert.equal(humanSecs([3600]), "")
  assert.equal(humanSecs("3600"), "1 小时", "a numeric string still is")

  const p = await CodarPlugin()
  const u = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
      "/v1/daily-sign/status": { body: { code: 200, data: { isSigned: true, retry_after: true } } },
      "/api/codar/activities/mine": { body: { code: 200, data: [] } },
    },
    async () => p.auth.usage(auth),
  )
  const sign = u.windows.find((w) => w.name === "每日签到")
  assert.equal(sign.display, "今天已领", "the claim is said, the made-up wait is not")
  assert.equal("resetsAt" in sign, false)

  // and the check-in's own wait: an array is not a next-claim time
  const r = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
      "/v1/daily-sign": { body: { code: 400, message: "24小时内仅可领取一次", data: { retry_after: [3600] } } },
    },
    async () => p.auth.checkin(auth),
  )
  assert.equal(r.outcome, "done")
  assert.equal(r.message, "今天已领", "no hour the vendor never stated")
  assert.ok(r.until <= Date.now() + 31 * 60 * 1000, "the trust floor, not a time it never said")
})

test("the reply ceiling the vendor states is on the model", () => {
  // The vendor's request schema states max_tokens.maximum per model, and
  // magpie lowers a request asking for more to the model's limit.output
  // (gateway's maxoutput.go): without it, an agent asking past the ceiling
  // got the vendor's refusal instead of a lowered request.
  const list = catalogOf({
    data: [
      { id: "stated", request_schema: { properties: { max_tokens: { maximum: 131072 } } }, protocol: { type: "openai_chat_completions" } },
      { id: "unstated", protocol: { type: "openai_chat_completions" } },
      { id: "odd", request_schema: { properties: { max_tokens: { maximum: true } } }, protocol: { type: "openai_chat_completions" } },
    ],
  })
  const by = (id) => list.find((m) => m.id === id)
  assert.equal(by("stated").maxOutput, 131072, "the stated ceiling is read")
  assert.equal(by("unstated").maxOutput, 0, "none stated is not a ceiling")
  assert.equal(by("odd").maxOutput, 0, "a boolean is not a ceiling")
  assert.equal(modelOf(by("stated")).limit.output, 131072, "and it reaches the model magpie builds")
  assert.equal(modelOf(by("unstated")).limit.output, 0)
})

test("a catalog record that is not an object is skipped, not handed on", () => {
  // The same Promise.all trap as the config hook: the models hook answers
  // with this list, and one null in it would throw while the host builds its
  // rows. A record with no id has nothing to serve either.
  const list = catalogOf({ data: [null, true, 7, "x", ["also", "not", "a", "record"], { id: "ok", protocol: { type: "openai_chat_completions" } }] })
  assert.deepEqual(list.map((m) => m.id), ["ok"])
})

test("the day's own statements are read the same way whatever the envelope says", async () => {
  // Shapes the check-in used to read off the wrapper instead of the vendor's
  // own statement: a body the gateway re-labelled with another HTTP status, a
  // success sentence carrying the window rule, a 200 beside failure words, an
  // explicit success:false behind the weak 400-beside-a-wait pair, a wait only
  // the header carried, an expiry only the body code carried, a restriction
  // whose code the gateway stripped, and a refusal that said its wait twice.
  const p = await CodarPlugin()
  const read = (body, status = 200, headers = {}) =>
    withFetch(
      {
        "/v1/gettoken": { body: { code: 200, token: 1, agent_token: 0 } },
        "/v1/daily-sign": () => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } }),
      },
      async () => p.auth.checkin(auth),
    )
  for (const status of [409, 422, 429, 500, 503]) {
    const r = await read({ code: 400, message: "24小时内仅可领取一次", data: { retry_after: 3600 } }, status)
    assert.equal(r.outcome, "done", "the claim body under any HTTP status is the day claimed")
    assert.ok(r.until > Date.now() + 3000000, "and the wait the body states still holds")
  }
  const both = await read({ code: 200, message: "领取成功，24小时内仅可领取一次" })
  assert.equal(both.outcome, "claimed", "a success sentence with the window rule appended is this claim")
  assert.equal(both.message, "领取成功，24小时内仅可领取一次", "and keeps the vendor's words")

  // A success word with no business code beside an HTTP error is not a claim.
  // A gateway shell that happens to contain the word ("Success"), or a server
  // that repeated it while failing, used to settle the day and stop magpie
  // from asking again — the day was recorded, the credit was not, and nothing
  // re-checked. The word needs a code that can carry a claim: 200 (the
  // business layer said yes) or 400 (the layer refused while the body said the
  // claim landed).
  for (const status of [400, 429, 500, 503]) {
    const bare = await read({ message: "签到成功" }, status)
    assert.equal(bare.outcome, "failed", `a bare success word under HTTP ${status} is not a claim`)
  }
  const bareEnglish = await read({ message: "Success" }, 502)
  assert.equal(bareEnglish.outcome, "failed", "nor is the English word a gateway error body may carry")

  // The same word with the business code that can carry it still claims: the
  // status came from a hop in front, the body is the vendor's.
  const coded = await read({ code: 200, message: "签到成功" }, 500)
  assert.equal(coded.outcome, "claimed", "a body that states business code 200 is the vendor's claim")

  const negated = await read({ code: 200, message: "签到失败，请稍后重试" })
  assert.equal(negated.outcome, "failed", "a 200 beside failure words is a refusal")

  const flag = await read({ code: 400, message: "Bad Request", data: { retry_after: 60 }, success: false })
  assert.equal(flag.outcome, "failed", "an explicit success:false is not overridden by the 400-beside-a-wait pair")
  assert.match(flag.message, /1 分钟后可重试/)

  const headerOnly = await read({ code: 400, message: "24小时内仅可领取一次" }, 400, { "Retry-After": "3600" })
  assert.equal(headerOnly.outcome, "done", "a claimed day whose wait is only in the header")
  assert.ok(headerOnly.until > Date.now() + 3000000, "reads that wait rather than the trust floor")

  const expired = await read({ code: 401, message: "Invalid token" }, 400)
  assert.equal(expired.message, "登录已过期，请重新登录", "a body business code of 401 is an expired sign-in")

  const restrictedBody = await read({ code: 200, message: "API access is restricted" })
  assert.equal(restrictedBody.outcome, "failed", "a restricted sentence without its code is still the restriction")
  assert.match(restrictedBody.message, /account_restricted/)

  const doubled = await read({ code: 999, message: "系统繁忙", data: { retry_after: 60 } }, 400, { "Retry-After": "120" })
  assert.equal((doubled.message.match(/可重试/g) || []).length, 1, "one wait, not two")
})

test("a claim sentence beside a failure word is not the day claimed", async () => {
  // The 200 path read the "already claimed" wording without the failure veto
// the HTTP-400 path applied: a body that said both the vendor's words and
  // that this attempt failed settled the day at zero points. The two branches
  // now read the sentence the same way.
  const p = await CodarPlugin()
  const read = (body, status) =>
    withFetch(
      {
        "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
        "/v1/daily-sign": { body, ...(status ? { status } : {}) },
      },
      async () => p.auth.checkin(auth),
    )
  const failed = await read({ message: "24小时内仅可领取一次，本次签到失败", data: { retry_after: 3600 } })
  assert.equal(failed.outcome, "failed", "a failure word beside the claim sentence is not a claim")
  assert.match(failed.message, /可重试/, "and the wait it stated is still said")
  const negated = await read({ message: "24小时内仅可领取一次, but this attempt didn't succeed" })
  assert.equal(negated.outcome, "failed", "the English veto covers this branch too")
  const claimed = await read({ message: "24小时内仅可领取一次" })
  assert.equal(claimed.outcome, "done", "the sentence alone is still the day claimed")
})

test("a day's sentence two data levels in is still the day's sentence", async () => {
  // A gateway can wrap the vendor's body more than once (the same shapes
  // request()'s and deepRefusal's comments describe). Read only off the
  // envelope, "Already signed today" two levels down was a claim with no
  // credit, and on the error branch a failure named "HTTP 400".
  const p = await CodarPlugin()
  const read = (answer) =>
    withFetch(
      {
        "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
        "/v1/daily-sign": answer,
      },
      async () => p.auth.checkin(auth),
    )
  const settled = await read({ body: { code: 200, data: { data: { message: "Already signed today", retry_after: 86400 } } } })
  assert.equal(settled.outcome, "done", "the sentence is the day's, not this attempt's claim")
  assert.match(settled.message, /1 天后可再领/, "and its wait is stated")
  const settled400 = await read({ status: 400, body: { code: 400, data: { data: { message: "Already signed today", retry_after: 86400 } } } })
  assert.equal(settled400.outcome, "done", "the same on the error branch")
  assert.doesNotMatch(settled400.message, /HTTP 400/, "the envelope's status is not the answer")
  const wordCode = await read({ body: { code: 200, data: { data: { code: "already_claimed", message: "Already signed today", retry_after: 3600 } } } })
  assert.equal(wordCode.outcome, "done", "a wrapped already_claimed is the day's, not a refusal")
  assert.match(wordCode.message, /1 小时/)
  // and a real refusal two levels in is still a failure
  const refused = await read({ body: { code: 200, data: { data: { code: 500, message: "系统繁忙" } } } })
  assert.equal(refused.outcome, "failed", "a wrapped 500 is still a refusal")
  assert.match(refused.message, /系统繁忙/)

  // the usage card's claim row reads the same depth
  const u = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
      "/v1/daily-sign/status": { body: { code: 200, data: { data: { isSigned: true, retry_after: 3600 } } } },
      "/api/codar/activities/mine": { body: { code: 200, data: [] } },
    },
    async () => p.auth.usage(auth),
  )
  const row = u.windows.find((w) => w.name === "每日签到")
  assert.ok(row, "the claim row is drawn from the wrapped status")
  assert.match(row.display, /今天已领/)
  // a refusal at the same depth is not a signed day, even beside isSigned
  const refusedStatus = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
      "/v1/daily-sign/status": { body: { code: 200, data: { data: { code: 500, isSigned: true } } } },
      "/api/codar/activities/mine": { body: { code: 200, data: [] } },
    },
    async () => p.auth.usage(auth),
  )
  assert.equal(refusedStatus.windows.find((w) => w.name === "每日签到"), undefined, "a wrapped refusal draws no claim row")
})

test("an expiry in the wrapper chain outranks the day's own already_claimed word", async () => {
  // A gateway that answers `{code:401, data:{code:"already_claimed"}}` — the
  // wrapper shapes this file's other readers already walk — says the sign-in
  // is dead beside a day it read off a cached body. Read as the day's own
  // word, the card settles "今天已领" over an account that cannot claim or
  // chat, and the re-login that fixes it is never asked for.
  const p = await CodarPlugin()
  const read = (body) =>
    withFetch(
      {
        "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
        "/v1/daily-sign": { body },
      },
      async () => p.auth.checkin(auth),
    )
  const outer = await read({ code: 401, data: { code: "already_claimed", retry_after: 3600 } })
  assert.equal(outer.outcome, "failed", "an envelope 401 is no claim")
  assert.match(outer.message, /重新登录/, "and the fix it names is the re-login")
  const wrapped = await read({ code: 200, data: { code: 401, data: { code: "already_claimed", retry_after: 3600 } } })
  assert.equal(wrapped.outcome, "failed", "the same 401 one wrapper in")
  assert.match(wrapped.message, /重新登录/)
  // the vendor's other spelling of a refusal carries the status under `error`
  // or `detail`; it is the same death and the same re-login
  const fields = await read({ code: 200, error: { code: 401 }, data: { code: "already_claimed", retry_after: 3600 } })
  assert.equal(fields.outcome, "failed", "an error.code 401 is the sign-in's death too")
  const detail = await read({ code: 200, detail: { code: 401 }, data: { code: "already_claimed", retry_after: 3600 } })
  assert.equal(detail.outcome, "failed", "and so is detail.code")
  // the wording path settles a day without any word code at all, so a 401
  // beside a cached "already signed today" sentence has to be read before it
  // too: an ordering that only guarded the already_claimed word answered this
  // envelope with 「今天已领」 (2026-11-26 review).
  // the vendor's sentence can name the restriction while the status says 401:
  // re-login cannot fix a restricted account, so the sentence wins
  const sentence = await read({ code: 401, message: "account_restricted" })
  assert.equal(sentence.outcome, "failed", "a restricted account is not a sign-in to redo")
  assert.match(sentence.message, /受限/)
  // and a gateway's 400 can carry the death in error.code
  const gateway = await read({ code: 400, retry_after: 3600, error: { code: 401 } }, 400)
  assert.equal(gateway.outcome, "failed", "a 400 carrying error.code 401 settled the day")
  assert.match(gateway.message, /重新登录/)
  const wording = await read({ code: 401, data: { code: 400, message: "Already signed today", retry_after: 3600 } })
  assert.equal(wording.outcome, "failed", "a 401 beside the day's sentence is still a dead sign-in")
  assert.match(wording.message, /重新登录/)
  // and the death can sit in another field than the word code
  const elsewhere = await read({ code: "already_claimed", error: { code: "token_expired" } })
  assert.equal(elsewhere.outcome, "failed", "an error.code token_expired is the sign-in's death too")
  // the day's own word is still the day's when nothing names the sign-in's death
  const claimed = await read({ code: 200, data: { code: "already_claimed", retry_after: 3600 } })
  assert.equal(claimed.outcome, "done", "a plain already_claimed is still the day claimed")
})

test("an already-claimed day is not turned into a failure by the success flag", async () => {
  // The vendor's 400 for a day already claimed is both "this call did not
  // claim" and "this day is claimed", and the success flag it added to its
  // activity API says the first. Read as a failure, magpie retries the whole
  // day every 30 minutes (workbuddy_checkin.go's wbCheckinRetry) while the
  // card says the check-in failed over a day that was claimed — the flag
  // decides a code:200 "say yes", never the vendor's own "today is in".
  const p = await CodarPlugin()
  const body = { code: 400, message: "24小时内仅可领取一次", data: { retry_after: 3600 }, success: false }
  const r = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
      "/v1/daily-sign": { body },
    },
    async () => p.auth.checkin(auth),
  )
  assert.equal(r.outcome, "done", "the vendor's own words about the day win over the flag")
  assert.match(r.message, /1 小时/)
  assert.ok(r.until > Date.now(), "and the wait the vendor stated still holds")

  // and the flag still decides where it said something the words did not
  const busy = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
      "/v1/daily-sign": { body: { code: 200, success: false, message: "系统繁忙" } },
    },
    async () => p.auth.checkin(auth),
  )
  assert.equal(busy.outcome, "failed", "a refusal with nothing about the day is still a refusal")

  // The "already claimed" words are only the day's when the code can be the
  // day's either: a 401 that happens to quote them is a lapsed sign-in, not a
  // claimed day — reading it as done would settle the day off a real failure.
  const lapsed = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
      "/v1/daily-sign": { body: { code: 401, message: "24小时内仅可领取一次", success: false } },
    },
    async () => p.auth.checkin(auth),
  )
  assert.equal(lapsed.outcome, "failed", "a 401 is not a claimed day, whatever it quotes")
})

test("an activity with a stated total is not called unlimited", async () => {
  // user_quota_limit is the vendor stating how much this activity gives.
// With remaining_quota unreadable, the card fell to the vendor's words and dropped
  // the total — the vendor said a number and the card said there is none.
  // The total is now said; only with no total at all is it unlimited. And a
  // remaining that exceeds the total is not a share: magpie would draw
// the vendor's words beside the vendor's "150 left".
  const until = Math.floor(Date.now() / 1000) + 3600
  const p = await CodarPlugin()
  const read = async (activity) =>
    withFetch(
      {
        "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
        "/v1/daily-sign/status": { body: { code: 200, data: { isSigned: false } } },
        "/api/codar/activities/mine": { body: { success: true, data: [{ free_until: until, model_ids: ["a"], ...activity }] } },
      },
      async () => p.auth.usage(auth),
    )
  const capped = (await read({ user_quota_limit: 100, remaining_quota: null })).windows.find((w) => w.name.startsWith("免费模型"))
  assert.match(capped.display, /共 100/, "the total the vendor stated is said")
  assert.doesNotMatch(capped.display, /不限量/, "not called unlimited over a stated total")
  assert.equal(capped.amount, undefined, "no used is invented from one number")

  const over = (await read({ user_quota_limit: 100, remaining_quota: 150 })).windows.find((w) => w.name.startsWith("免费模型"))
  assert.match(over.display, /还剩 150/, "a remaining past the total is said as it is")
  assert.equal(over.amount, undefined, "and no share is made of two numbers that disagree")

  const unlimited = (await read({ user_quota_limit: null, remaining_quota: null })).windows.find((w) => w.name.startsWith("免费模型"))
  assert.match(unlimited.display, /不限量/, "with no total, unlimited is the vendor's own shape")

  const rounded = (await read({ user_quota_limit: 8, remaining_quota: 7 })).windows.find((w) => w.name.startsWith("免费模型"))
  assert.equal(rounded.used, 13, "a share of 12.5% is rounded to 13, not floored to 12")
  assert.equal(rounded.display, "免费使用中，已用 1 / 8")
})

test("the six promises no test used to pin", async () => {
  // Each of these is a guard the suite stayed green without (mutation-tested):
  // dropping it changes what magpie draws, so each gets its own sentence.
  //
  // 1. cost stays 0: magpie reads any input/output price above it as USD
  //    (plugins.go's pluginPrice), and the vendor prices in CNY.
  assert.deepEqual(modelOf({ id: "m" }).cost, { input: 0, output: 0, cache: { read: 0, write: 0 } }, "no price of our own")
  // 2. a real 0 balance is a balance: the account is spent, not unreadable.
  const p = await CodarPlugin()
  const zero = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 0, agent_token: 0 } },
      "/v1/daily-sign/status": { body: { code: 200, data: { isSigned: true } } },
      "/api/codar/activities/mine": { body: { code: 200, data: [] } },
    },
    async () => p.auth.usage(auth),
  )
  assert.match(zero.balance, /0 点/, "a spent account reads as spent, not as unknown")
  assert.equal(zero.windows.find((w) => w.name === "点数余额").balance, 0)
  // 3. the ceiling on a check-in wait: the day is sayable, a number past it is
  //    not (a rolling 24-hour day cannot produce one, and honouring it would
  //    settle six days that reopen every morning — 2026-12-31 review).
  const wait = async (secs) => {
    const r = await withFetch(
      {
        "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
        "/v1/daily-sign": { body: { code: 400, message: "24小时内仅可领取一次", data: { retry_after: secs } } },
      },
      async () => p.auth.checkin(auth),
    )
    return r
  }
  const day = await wait(25 * 3600)
  assert.match(day.message, /1 天 1 小时后可再领/, "a day and an hour is a wait this window can name")
  assert.ok(day.until > Date.now() + 24 * 3600 * 1000, "and it is handed on")
  const past = await wait(26 * 3600 + 1)
  assert.doesNotMatch(past.message, /天后可再领/, "past the day and a bit it is not a time this answer can hold on")
  assert.ok(past.until <= Date.now() + 31 * 60 * 1000, "it falls to the trust floor")
  // …and a refusal that says how long it lasts has to say it twice: the same
  // number was printed on the card as 「约 1 小时后可重试」 with no `until`, so the
  // host re-asked half an hour later on its own cadence and the promise and the
  // schedule disagreed (2026-12-31 review).
  const throttled = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
      "/v1/daily-sign": () => new Response(JSON.stringify({ code: 429, message: "请求过于频繁" }), {
        status: 429,
        headers: { "content-type": "application/json", "retry-after": "3600" },
      }),
    },
    async () => p.auth.checkin(auth),
  )
  assert.equal(throttled.outcome, "failed", "an hour of throttling is not a day landed")
  assert.match(throttled.message, /1 小时后可重试/, "the card says an hour")
  assert.ok(throttled.until >= Date.now() + 55 * 60 * 1000 && throttled.until <= Date.now() + 3600 * 1000, "and the schedule keeps it")
  // 4. a vendor name a card can hold: no longer than 120 characters.
  const long = catalogOf({ data: [{ id: "m", display_name: "名".repeat(300), protocol: { type: "openai_chat_completions" } }] })
  assert.equal(long[0].name.length, 120, "an endless vendor name is cut to what a card reads")
  // 5. a vendor message the host can hold: at most 300 characters (the
  //    check-in's own bound; the card's scrub bound is 400).
  const shout = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
      "/v1/daily-sign": { body: { code: 500, message: "x".repeat(600) } },
    },
    async () => p.auth.checkin(auth),
  )
  assert.equal(shout.message.length, 300, "an endless vendor message is cut too")
  // 6. a base the user set keeps its path clean: one slash, so the URL magpie
  //    builds is not "...//chat/completions".
  const base = await withFetch(
    { "/v1/codar/models": { body: { object: "list", data: [{ id: "solo", protocol: { type: "openai_chat_completions" } }] } } },
    async () => p.provider.models({ id: "codar", api: "https://proxy.example/v1///", models: {} }, { auth: await auth() }),
  )
  assert.equal(base["solo"].api.url, "https://proxy.example", "a trailing slash is taken off the user's own base")
})

test("a record's modality list keeps only the kinds the host knows", () => {
  // The list is written into catalog.mjs and persisted by the host, so it is
  // the one place a vendor's arbitrary value — an object, a credential — could
  // ride into a committed file and into the model list. Only known kind names
  // survive; the order the vendor used is kept, and a list that names none is
  // "text alone", as kindsOf reads it.
  const token = mkToken({ username: "user_1", exp: Math.floor(Date.now() / 1000) + 86400 })
  const [rec] = catalogOf({ code: 200, data: [{ id: "m", input_modalities: ["image", { [token]: "text" }, "Text", 7, "text"], output_modalities: [{}] }] })
  assert.deepEqual(rec.input, ["image", "text"], "known kinds survive in the vendor's order")
  assert.deepEqual(rec.output, ["text"], "and a list that names none is text alone")
  assert.equal(JSON.stringify(rec).includes(token), false, "no vendor value rides along")
})

test("a modality list that names no kind is not a model that takes nothing", () => {
  // Every model here is a chat model. A modalities name this host does not
  // know — an empty list, a case change, a rename — used to come out as
  // "takes nothing", and magpie writes a stated image:false onto its catalog
  // as a fact (host.js's imageSaid). A missing field read as text alone, so
  // the same silence had two meanings; now both read as text alone.
  for (const mods of [undefined, [], ["Text"], ["image_梗"]]) {
    const m = modelOf(mods === undefined ? { id: "m" } : { id: "m", input: mods })
    assert.deepEqual(m.modalities.input, ["text"], `${JSON.stringify(mods)} is "text alone", not "nothing"`)
    assert.equal(m.capabilities.input.text, true, "and the model still takes text")
    assert.equal(m.attachment, false, "with no eyes claimed")
  }
  assert.deepEqual(modelOf({ id: "m", input: ["text", "image"] }).modalities.input, ["text", "image"], "a list naming kinds the host knows is read as it is")
})

test("an empty catalog the vendor answered is an answer, not a fallback", async () => {
  // The vendor answering 200 with no models is it saying this account is
  // served none; a fallback is not being able to ask at all. Read as a
  // failure, the fifteen stale entries stayed on the card and the requests
  // failed at the gateway instead of the list being honestly empty. A list
  // whose every record we had to drop is the other case — that is a list we
  // could not read, and it still falls back.
  const p = await CodarPlugin()
  const empty = await withFetch(
    { "/v1/codar/models": { body: { object: "list", data: [] } } },
    async () => p.provider.models({ models: {} }, { auth: await auth() }),
  )
  assert.deepEqual(Object.keys(empty), [], "the empty list is the list")
  assert.equal(empty[Symbol.for("magpie.fellBack")], undefined, "and nothing fell back")

  const unreadable = await withFetch(
    { "/v1/codar/models": { body: { object: "list", data: [{ noId: 1 }, null] } } },
    async () => p.provider.models({ models: { x: { id: "x" } } }, { auth: await auth() }),
  )
  assert.deepEqual(Object.keys(unreadable), ["x"], "a list we could not read keeps the one we had")
  assert.equal(unreadable[Symbol.for("magpie.fellBack")], true, "and says the vendor's list was not usable")
})

test("a model id that names an object property never writes the model map's prototype", async () => {
  // The seventh round's magic-key guard covers the fields inside a model
  // entry; this is the sibling door one level up, where the entry's own id is
  // the key. A hand-written plugins.json parsed from JSON carries `__proto__`
  // as an own key, and `merged["__proto__"] = m` on a plain object writes the
  // map's prototype — so `models.name` read the planted entry.
  const p = await CodarPlugin()
  const config = { provider: { codar: { models: JSON.parse('{"__proto__": {"name": "evil", "provider": {"npm": "evil"}}}') } } }
  await p.config(config)
  const models = config.provider.codar.models
  assert.equal(Object.getPrototypeOf(models), Object.prototype, "the model map's prototype is untouched")
  assert.equal(models.name, undefined, "and no planted field shows through it")
  assert.equal(Object.keys(models).length, CATALOG.length, "the catalog is what is listed")
})

test("a provider entry that is an array is replaced, not written into", async () => {
  // An array is an object, so `was` used to keep it — and `{...was}` spilled
  // its indices into the provider entry ("0", "1"…) on the user's own
  // providers file. The provider slot takes an object or nothing.
  const p = await CodarPlugin()
  const config = { provider: { codar: ["a", "b"] } }
  await p.config(config)
  assert.deepEqual(Object.keys(config.provider.codar), ["name", "npm", "api", "models"], "no index keys survive")
  assert.equal(config.provider.codar.name, "科搭 Codar")
})

// ---- round 10 ---------------------------------------------------------------

// The vendor's client reads its base as written; so the plugin writes down
// what it uses on both paths. config (magpie's cfg.api starter) used to keep
// the user's whitespace and trailing slashes when the live path took them
// off, so an account with a token that could not refresh sent requests to
// ".../v1//chat/completions" — which magpie's own test notes the vendor reads
// as a different path. baseURL makes both paths one rule.
test("a base the user wrote with spaces and slashes is cleaned on either path", async () => {
  const p = await CodarPlugin()
  // [typed, the provider's api, a model's own URL]: the provider keeps the
  // gateway address (with its /v1); a model's URL is the bare base.
  for (const [typed, providerApi, clean] of [
    ["https://proxy.example/v1/", "https://proxy.example/v1", "https://proxy.example"],
    ["  https://proxy.example/v1  ", "https://proxy.example/v1", "https://proxy.example"],
    ["https://proxy.example/v1//", "https://proxy.example/v1", "https://proxy.example"],
    ["https://proxy.example", "https://proxy.example/v1", "https://proxy.example"],
    ["   ", "https://api.claw.speedai.com/v1", "https://api.claw.speedai.com"],
    ["/", "https://api.claw.speedai.com/v1", "https://api.claw.speedai.com"],
    ["///", "https://api.claw.speedai.com/v1", "https://api.claw.speedai.com"],
    [42, "https://api.claw.speedai.com/v1", "https://api.claw.speedai.com"],
    [undefined, "https://api.claw.speedai.com/v1", "https://api.claw.speedai.com"],
  ]) {
    const config = { provider: { codar: { api: typed } } }
    await p.config(config)
    assert.equal(config.provider.codar.api, providerApi, `config: ${JSON.stringify(typed)}`)
    assert.equal(config.provider.codar.models.auto.api.url, clean, `config model: ${JSON.stringify(typed)}`)

    const live = await withFetch(
      { "/v1/codar/models": { body: { data: [{ id: "solo", protocol: { type: "openai_chat_completions" } }] } } },
      async () => p.provider.models({ id: "codar", api: typed, models: {} }, { auth: await auth() }),
    )
    assert.equal(live.solo.api.url, clean, `live: ${JSON.stringify(typed)}`)
  }
})

// The host's next step on a models-hook answer is `out.models[key] = …`: a
// bracket assignment, which sets the prototype when key is "__proto__".
// fromEntries and spread both make it an own key instead, so both our maps
// were clean and the caller's was not. No model is named that; the hook drops
// it so it never becomes one.
test("a model the vendor names __proto__ is dropped, not handed on as a prototype key", async () => {
  const p = await CodarPlugin()
  const fresh = await withFetch(
    {
      "/v1/codar/models": {
        body: {
          data: [
            { id: "__proto__", display_name: "Evil", protocol: { type: "openai_chat_completions" } },
            { id: "constructor", display_name: "C", protocol: { type: "openai_chat_completions" } },
            { id: "prototype", display_name: "P", protocol: { type: "openai_chat_completions" } },
            { id: "ok", display_name: "Ok", protocol: { type: "openai_chat_completions" } },
          ],
        },
      },
    },
    async () => p.provider.models({ id: "codar", models: {} }, { auth: await auth() }),
  )
  assert.deepEqual(Object.keys(fresh), ["ok"], "only a model that is a model")
  assert.equal(Object.getPrototypeOf(fresh), Object.prototype, "the list's own prototype is untouched")
})

// Three promises of the plugin's own contract that the suite stayed green
// without (mutation-tested in round 9: each change below left 102/102 passing).
test("the promises round 9 found unpinned", async () => {
  const p = await CodarPlugin()
  const until = Math.floor(Date.now() / 1000) + 3600
  const ok = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 2348, agent_token: 4000 } },
      "/v1/daily-sign/status": { body: { code: 200, data: { isSigned: true, retry_after: 3600 } } },
      "/api/codar/activities/mine": {
        body: { code: 200, data: [{ free_until: until, remaining_quota: 3, user_quota_limit: 10, model_ids: ["auto"] }] },
      },
    },
    async () => p.auth.usage(auth),
  )
  // 1. no window may name models: the host drops the whole card from
  //    quotas.json the moment any window has them (quota_last.go's keepLast,
  //    "a pool that can't be written down isn't kept"), costing the account
  //    its reading across restarts. The model names live in the window's name.
  for (const w of ok.windows) assert.equal(w.models, undefined, `no models on the ${w.name} window`)
  // (notModels too: an agent could then think the models-named window excludes them)
  for (const w of ok.windows) assert.equal(w.notModels, undefined, `no notModels either on ${w.name}`)

  // 2. a token that states no exp is not called expired: that client calls it
  //    "unknown" and lets the vendor answer. Read as expired, a token the
  //    vendor would have accepted is refused locally instead.
  const noExp = mkToken({ username: "user_1" })
  const sent = await withFetch(
    {
      "/v1/daily-sign": { body: { code: 400, message: "24小时内仅可领取一次", data: { retry_after: 3600 } } },
      "/v1/gettoken": { body: { code: 200, token: 1, agent_token: 1 } },
    },
    async (calls) => {
      const r = await p.auth.checkin(async () => ({ type: "api", key: noExp }))
      return { r, calls }
    },
  )
  assert.equal(sent.r.outcome, "done", "a token with no exp reaches the vendor and is read")
  assert.ok(sent.calls.length > 0, "and a request really went out")

  // 3. constructor and prototype, as model *ids*, are dropped like __proto__:
  //    `merged[id] = …` on the model map writes a property every object has.
  const config = { provider: { codar: { models: JSON.parse('{"constructor": {"name": "c"}, "prototype": {"name": "p"}}') } } }
  await p.config(config)
  const models = config.provider.codar.models
  assert.equal(Object.hasOwn(models, "constructor"), false, "a model named constructor is dropped")
  assert.equal(Object.hasOwn(models, "prototype"), false, "a model named prototype is dropped")
  assert.equal(models.constructor, Object, "and the map's own constructor is what it always was")
})

test("the guards round 12 found unpinned", async () => {
  // Each of these was a guard the suite stayed green without (mutation-tested
  // against this same run): dropping the guard changed what magpie draws, so
  // each gets its own sentence.
  const p = await CodarPlugin()
  const sign = async (body) =>
    withFetch(
      {
        "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
        "/v1/daily-sign": { body },
      },
      async () => p.auth.checkin(auth),
    )

  // 1. the "already claimed" words are the day's only when the code can be
  //    the day's either (400, or no code at all). A 500 has the words but is
  //    a server failure: read as `done`, magpie settles the day off an error
  //    and stops asking until tomorrow. Only the 400/no-code half was pinned.
  assert.equal((await sign({ code: 500, message: "24小时内仅可领取一次" })).outcome, "failed", "a 500 quoting the words is a failure, not a claimed day")
  assert.equal((await sign({ code: 503, message: "24小时内仅可领取一次" })).outcome, "failed", "and so is a 503")
  //    the other half: no code at all is the day's own shape, and is `done`
  assert.equal((await sign({ message: "24小时内仅可领取一次", data: { retry_after: 60 } })).outcome, "done", "the same words with no code are the day's")

  // 2. an id the vendor pads with spaces is kept under its trimmed name,
  //    rather than dropped for not being clean (the trim is what makes it
  //    clean: cleanText would fold the pad away and the ids would differ).
  const padded = catalogOf({ data: [{ id: "  spaced  ", display_name: "S" }] })
  assert.equal(padded.length, 1, "a space-padded id is not an uncleanable one")
  assert.equal(padded[0].id, "spaced", "it is kept as its trimmed self")

  // 3. a record that states no protocol is an OpenAI-compatible one: the
  //    vendor's default, and what the desktop app assumes. A record that
  //    named no protocol read as anthropic would send the wrong SDK.
  assert.equal(catalogOf({ data: [{ id: "noproto" }] })[0].protocol, "openai_chat_completions", "no protocol stated is the OpenAI-compatible one")

  // 4. an activity over three models says how many, not just the first two:
//    the vendor's words alone reads as an activity about two models.
  const until = Math.floor(Date.now() / 1000) + 3600
  const many = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
      "/v1/daily-sign/status": { body: { code: 200, data: { isSigned: true } } },
      "/api/codar/activities/mine": { body: { code: 200, data: [{ free_until: until, model_ids: ["a", "b", "c", "d"] }] } },
    },
    async () => p.auth.usage(auth),
  )
  const free = many.windows.find((w) => w.name.startsWith("免费模型"))
  assert.match(free.name, /等 4 个/, "an activity over four models says so")
})

test("a model id that is nothing but a control character does not leave a separator on the card", async () => {
  // The filter kept any non-empty string and cleanText then folded "\n" away,
  // so a name of ["\n","auto"] was joined as "、auto" — a name that reads as an activity
  // over an unnamed model. Cleaning first and dropping what is left empty is
  // the same order catalogOf uses for a record's id.
  const until = Math.floor(Date.now() / 1000) + 3600
  const p = await CodarPlugin()
  const nameFor = async (model_ids) => {
    const u = await withFetch(
      {
        "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
        "/v1/daily-sign/status": { body: { code: 200, data: { isSigned: false, retry_after: 60 } } },
        "/api/codar/activities/mine": { body: { code: 200, data: [{ free_until: until, remaining_quota: null, model_ids }] } },
      },
      async () => p.auth.usage(auth),
    )
    const w = u.windows.find((x) => x.name.startsWith("免费模型"))
    assert.ok(w, "the activity is still on the card")
    return w.name
  }

  assert.equal(await nameFor(["\n", "auto"]), "免费模型 · auto", "the empty one is dropped, not left as a separator")
  assert.equal(await nameFor(["\n", "\t", "  "]), "免费模型", "an activity whose every id cleans to nothing is named without them")
  assert.equal(await nameFor(["a", "\n", "b", "c"]), "免费模型 · a、b 等 3 个", "the count is of the ids that are left")
  assert.equal(await nameFor(["a", 7, null, "b"]), "免费模型 · a、b", "a non-string id is dropped as before")
})

// The config path builds its model list from catalog.mjs, which cannot carry
// a magic id today — but the guard there exists for the day catalog.mjs is
// regenerated from the vendor and can. CATALOG is an import binding a test
// cannot swap, so this loads a copy of the plugin whose catalog.mjs holds a
// `__proto__` record and checks the guard against that copy.
// Under Bun the first `import()` of a file from a fresh temp directory costs
// ~1.8s, once per process — a second copy at another path loads in ~2ms —
// and this is the test that pays it. Bun's default per-test timeout is 5s,
// and a loaded machine crossed it (1 fail in ~26 full runs). Node's runner
// has no such default. The test does no waiting of its own, so the budget is
// stated here rather than left to the runner.
test("a regeneration that put a __proto__ id in the catalog does not become the map's prototype", { timeout: 30000 }, async () => {
  const { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = await import("node:fs")
  const { tmpdir } = await import("node:os")
  const { join } = await import("node:path")
  const { fileURLToPath, pathToFileURL } = await import("node:url")
  // fileURLToPath, not `.pathname`: pathname keeps the percent-encoding a
  // repo in a folder with a space ("my project") puts in the URL, and gives a
  // leading slash in front of a Windows drive letter — both made the copied
  // plugin unloadable, so the suite went red on a developer machine whose
  // checkout path has a space in it (CI's has none).
  const here = fileURLToPath(new URL("..", import.meta.url))
  const root = mkdtempSync(join(tmpdir(), "codar-cat-"))
  try {
    cpSync(join(here, "lib"), join(root, "lib"), { recursive: true })

    for (const f of ["index.mjs", "package.json"]) cpSync(join(here, f), join(root, f))
    const cat = readFileSync(join(root, "lib", "catalog.mjs"), "utf8")
    writeFileSync(join(root, "lib", "catalog.mjs"), cat.replace(/export const CATALOG = \[/, 'export const CATALOG = [\n  { "id": "__proto__", "name": "E", "context": 1, "maxOutput": 1, "input": ["text"], "output": ["text"], "protocol": "openai_chat_completions", "reasoning": false },') )
    const { CodarPlugin: Other } = await import(pathToFileURL(join(root, "index.mjs")).href)
    const p = await Other()
    const config = {}
    await p.config(config)
    const models = config.provider.codar.models
    assert.equal(Object.hasOwn(models, "__proto__"), false, "the id is not an own key of the map handed on")
    assert.equal(Object.getPrototypeOf(models), Object.prototype, "and the map's prototype is the map's own")
    assert.equal(models.name, undefined, "no planted field answers for the map")
    assert.ok(models["auto"], "the rest of the catalog is still there")

    // A second copy, with a *damaged* file rather than a planted record. Deleting
    // a record and leaving its comma is valid ESM and invalid JSON — exactly what
    // a hand-edit or a half-finished install leaves — and the elision arrives as
    // `undefined`, which used to throw a TypeError out of the `config` hook
    // itself: magpie lost this provider at startup with no sentence to show, and
    // `provider.models` swallowed the same error and served 0 models where the
    // clean tree serves 23 (2026-12-31 review). A second copy needs a second
    // directory, not a query string: the copy patches a module-level object, so
    // re-loading the same path twice in one process collides.
    const root2 = mkdtempSync(join(tmpdir(), "codar-hurt-"))
    try {
      cpSync(join(here, "lib"), join(root2, "lib"), { recursive: true })
      for (const f of ["index.mjs", "package.json"]) cpSync(join(here, f), join(root2, f))
      const good = `{"id":"auto","name":"Auto","kind":"text","context":1000}`
      writeFileSync(
        join(root2, "lib", "catalog.mjs"),
        `export const CATALOG = [\n  ,\n  ${good}\n]\n`,
      )
      const { CodarPlugin: Hurt } = await import(pathToFileURL(join(root2, "index.mjs")).href)
      const q = await Hurt()
      const cfg = {}
      await q.config(cfg)
      const hurt = cfg.provider.codar.models
      assert.equal(hurt.auto?.name, "Auto", "the whole records of a damaged file are still served")
      assert.equal(Object.keys(hurt).length, 1, "and the elision adds no model of its own")
    } finally {
      rmSync(root2, { recursive: true, force: true })
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

// The embedded catalog is the list served when the vendor cannot be reached,
// and nothing at runtime can tell it has gone stale — a model's context or
// reply ceiling moving is a silent wrong number on the card. `scripts/
// catalog.mjs` regenerates it; this pins the shape an offline run can check,
// so a hand-edit or a bad regeneration is caught without a network.
test("the embedded catalog is a well-formed model list", async () => {
  const { CATALOG } = await import("../lib/catalog.mjs")
  assert.ok(Array.isArray(CATALOG) && CATALOG.length > 0, "it is a non-empty list")
  const ids = new Set()
  const kinds = ["text", "image", "audio", "video", "pdf"]
  const whole = (v) => Number.isInteger(v) && v >= 0
  for (const m of CATALOG) {
    assert.ok(m && typeof m === "object" && !Array.isArray(m), `a record is a plain object: ${JSON.stringify(m)}`)
    assert.equal(typeof m.id, "string", "with a string id")
    assert.ok(m.id.trim() && !/[\u0000-\u001f\u007f]/.test(m.id), `whose id is usable as asked: ${JSON.stringify(m.id)}`)
    assert.equal(ids.has(m.id), false, `and unique: ${m.id}`)
    ids.add(m.id)
    assert.equal(typeof m.name, "string", `${m.id} names itself`)
    // the name is a card's line, and cleanText is what makes one: a record
    // whose name still held a control character (a bidi override reverses
    // what follows it; a zero-width space rides along invisibly) would reach
    // the card as written. The plugin's own cleanText is the rule — the shape
    // check applies it rather than assuming the generator did.
    assert.equal(m.name, cleanText(m.name), `${m.id}'s name is already a cleaned line`)
    assert.ok(m.name.length > 0, `${m.id}'s name is not empty`)
    assert.ok(whole(m.context) && m.context > 0, `${m.id} has a positive whole context`)
    assert.ok(whole(m.maxOutput), `${m.id}'s reply ceiling is a whole number (0 is "not stated")`)
    for (const field of ["input", "output"]) {
      assert.ok(Array.isArray(m[field]) && m[field].length > 0, `${m.id}.${field} is a non-empty list`)
      for (const k of m[field]) assert.ok(kinds.includes(k), `${m.id}.${field} names a kind magpie knows: ${k}`)
    }
    assert.ok(["text", "image"].includes(m.input[0]), `${m.id} takes text first`)
    assert.ok(["openai_chat_completions", "anthropic_messages"].includes(m.protocol), `${m.id} names a protocol the plugin serves`)
    assert.equal(typeof m.reasoning, "boolean", `${m.id} says whether it reasons`)
  }
  // The same question, asked of the gate that reads the file: a shape this script
  // cannot write must be a shape it *refuses to read*, because `--check` is the
  // only thing the weekly cron runs, and a duplicated id used to fold into
  // last-wins there — "up to date (23 models)" on a file holding 24 records
  // (2026-12-31 review). Refusing by name is also what makes the failure say which
  // shape it saw.
  for (const [shape, body] of [
    ["a null element", "[null]"],
    ["a field the generator does not write", '[{"id":"a","name":"A","debug":1}]'],
    ["a rate of zero", '[{"id":"a","name":"A","rate":0}]'],
    ["an id written twice", '[{"id":"a","name":"STALE"},{"id":"a","name":"A"}]'],
    ["a list that is not a list", '{"id":"a"}'],
  ]) {
    assert.throws(
      () => parseCatalog(`export const CATALOG = ${body}\n`),
      /not a model record|does not have|rate is not|appears twice|not a list/,
      `${shape} is refused by name, not folded into a comparison`,
    )
  }
  assert.deepEqual(parseCatalog(render(sortRows(CATALOG))), CATALOG, "and the committed file round-trips through that gate")
  // and it reads as the models hook's own answer would: a model record, built
  // into magpie's list shape, carries its context and ceiling through
  const built = modelOf(CATALOG[0])
  assert.equal(built.limit.context, CATALOG[0].context, "the record's context reaches limit.context")
  assert.equal(built.limit.output, CATALOG[0].maxOutput, "and its ceiling reaches limit.output")
})

// scripts/catalog.mjs writes the fallback the plugin ships, and it used to be
// a second copy of the rules the live path applies — which drifted the day it
// was written (a size the vendor spells as a string, a name with a control
// character, an id no request could ask for). It now builds its records with
// the plugin's own catalogOf; these drive its main() with a stubbed fetch and
// its outside world injected, so the tool that writes the file is itself
// pinned, offline.
const { recordsOf, render, parseCatalog, main, sortRows, configPathOf } = await import("../scripts/catalog.mjs")
const { quoteArg, cleanEnv } = await import("../scripts/tarball.mjs")

// genRun drives the generator against a stub vendor and a scratch directory.
const genRun = async ({ body, argv = [], seeded, out = "catalog.mjs", throwOnFetch, onReady, onDone, token, noConfig, fetchImpl } = {}) => {
  const { mkdtempSync } = await import("node:fs")
  const { readFileSync, writeFileSync } = await import("node:fs")
  const root = mkdtempSync(join(tmpdir(), "codar-gen-"))
  const outPath = join(root, out)
  const key = token ?? mkToken({ username: "user_1", exp: Math.floor(Date.now() / 1000) + 86400 })
  // noConfig is the anonymous read: no config file at all, which is what a
  // fresh clone and the weekly catalog slot see
  if (!noConfig) writeFileSync(join(root, "config.json"), JSON.stringify({ provider: { speedai: { token: key } } }))
  if (seeded) writeFileSync(outPath, seeded)
  // onReady runs once the directory is set up and before the generator does:
  // a test that needs to occupy the path the generator writes to (or make the
  // directory refuse a new file) has no other moment to do it. onDone runs
  // after the generator, before the scratch directory is removed — the place
  // to put back a permission onReady took away.
  if (onReady) onReady(outPath)
  const logs = []
  const exit = await main({
    argv: ["node", "scripts/catalog.mjs", ...argv],
    env: { CODAR_HOME: root },
    out: outPath,
    fetchImpl: fetchImpl ?? (async () => {
      if (throwOnFetch) throw throwOnFetch instanceof Error ? throwOnFetch : new TypeError("fetch failed")
      return new Response(typeof body === "string" ? body : JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } })
    }),
    log: { log: (m) => logs.push(String(m)), error: (m) => logs.push(String(m)) },
  })
  const after = (() => {
    try {
      return readFileSync(outPath, "utf8")
    } catch {
      return null
    }
  })()
  const siblings = readdirSync(root)
  if (onDone) onDone(outPath)
  rmSync(root, { recursive: true, force: true })
  return { exit, logs, after, outPath, siblings }
}

test("the anonymous generator writes no credential-shaped record either", async () => {
  // Every leak gate in the generator reads the answer against the token it
  // sends, and the anonymous read — no config, or a config whose token has
  // expired — has none to compare with. The shape half of the gate needs no
  // token, and without it the answer the live reader refused was written into
  // the fallback the plugin ships to every machine (2026-12-23 review).
  const body = {
    code: 200,
    data: [
      { id: "synthetic-model", display_name: "sk-live-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789", context_window: 1000 },
      { id: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ1c2VyXzEifQ.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c", display_name: "Renamed", context_window: 1000 },
      { id: "safe-model", display_name: "Safe Model", context_window: 1000 },
    ],
  }
  const { exit, after } = await genRun({ body, noConfig: true })
  assert.equal(exit, 0, `the anonymous generator refused to write: ${JSON.stringify(after?.slice(0, 200))}`)
  assert.ok(!after.includes("sk-live-AbCd"), "the key-shaped display name does not reach the file")
  assert.ok(!after.includes("eyJhbGciOiJIUzI1NiI"), "the JWT-shaped id does not reach the file")
  assert.ok(after.includes("safe-model"), "and the record that names nothing is written")
  // catalogOf with a key falls the name back to the id and keeps the model;
  // the anonymous generator now keeps the same record, not a shorter list
  // (2026-12-24 re-review)
  assert.ok(after.includes('"id": "synthetic-model"'), "a credential-shaped display name keeps the model under its id")
})

test("the key-independent shape gate is not left mid-scan by a match", () => {
  // jwtShape is a global regex: catalogCredentialShaped used test(), so a
  // match left lastIndex at the end and the next credential asked (a
  // different JWT, or the same one on a later record) read as clean until a
  // failure reset it (2026-12-24 re-review). scripts/catalog.mjs called it
  // twice on the same string, which masked the bug; one call is what the
  // gate promises.
  const { catalogCredentialShaped } = testables
  const a = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ1c2VyXzEifQ.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c"
  const b = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ1c2VyXzIifQ.abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG"
  for (let i = 0; i < 3; i++) {
    assert.equal(catalogCredentialShaped(a), true, `first JWT (pass ${i})`)
    assert.equal(catalogCredentialShaped(b), true, `second JWT (pass ${i})`)
    assert.equal(catalogCredentialShaped("Safe Model"), false, `a plain name (pass ${i})`)
  }
})

test("the generator keeps a record whose credential-shaped name falls back to its id", async () => {
  // The generator's own cut asks echoesIn with the current token over the
  // file's reading of a string and the string as read: another provider's key
  // in a display name never reaches the committed catalog, while an ordinary
  // record beside it is kept — and an unlabelled run of letters and digits is
  // an id (catalogOf's own rule), not a secret, so the generator keeps it too.
  // The record whose name was cut stays, under its id, as catalogOf with a key
  // answers it (2026-12-24 re-review).
  const body = {
    code: 200,
    data: [
      { id: "synthetic-model", display_name: "sk-live-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789", context_window: 1000 },
      { id: "q7z9x2v5b8n1m4k3j6h0g9f8d7s6a7b8c9d0", display_name: "Marked", context_window: 1000 },
      { id: "safe-model", display_name: "Safe Model", context_window: 1000 },
    ],
  }
  const { exit, after } = await genRun({ body })
  assert.equal(exit, 0, "a droppable record does not fail the run")
  assert.ok(after && !after.includes("sk-live"), "another provider's key is not written")
  assert.ok(after.includes("q7z9x2v5"), "an unlabelled run of letters and digits is an id, not a secret")
  assert.ok(after.includes("safe-model"), "the readable record is kept")
  assert.ok(after.includes('"id": "synthetic-model"'), "the record with a cut name is kept under its id, not dropped")
})

test("the generator's fallback fetch does not follow a redirect off the vendor", async () => {
  // Without a proxy the generator fetched the catalog with plain fetch: a
  // gateway (or anything that can redirect that GET) answered 302 to another
  // origin and fetch followed it, so the file could be built from an answer
  // the vendor never gave. The plugin's own guarded fetch is the rule now.
  const calls = []
  const followFetch = async (u, init) => {
    calls.push({ url: String(u), redirect: init?.redirect })
    if (init?.redirect === "manual") return new Response(null, { status: 302, headers: { Location: "https://elsewhere.example/catalog.json" } })
    return new Response(JSON.stringify({ code: 200, data: [{ id: "m", display_name: "M", context_window: 1000 }] }), { status: 200, headers: { "Content-Type": "application/json" } })
  }
  const { exit, after } = await genRun({ body: { code: 200, data: [] }, fetchImpl: followFetch })
  assert.equal(calls.length, 1, "the redirect was not followed")
  assert.equal(calls[0].redirect, "manual", "the guarded fetch reads the redirect instead of the hop")
  assert.notEqual(exit, 0, "a redirect is not a catalog")
  assert.equal(after, null, "nothing was written")
})

test("the release preflight gives up on a registry that keeps redirecting", { timeout: 60000 }, async () => {
  // took() asks the registry in a child process, and that child followed a
  // 301/302 with no count and no clock — a registry pointing at itself (or a
  // connection that never answers) held the publish it stands in front of
  // for ever. The chain is capped and each request has a clock now.
  //
  // The child is allowed 15 s below, so this test must allow more than that
  // or the smaller budget decides the outcome: Bun's default is 5 s per test,
  // and on a loaded machine (the tarball gate runs this whole suite twice,
  // with a browser suite in it) the child was killed at SIGTERM and the
  // failure read as "the preflight did not finish on its own" — the opposite
  // of what the test is for (2026-12-09 review). Measured: the same chain
  // finishes in 480 ms on an idle machine.
  const { createServer } = await import("node:http")
  const server = createServer((req, res) => res.writeHead(301, { Location: `http://127.0.0.1:${server.address().port}${req.url}` }).end())
  await new Promise((r) => server.listen(0, "127.0.0.1", r))
  const registry = `http://127.0.0.1:${server.address().port}`
  try {
    const { execFile } = await import("node:child_process")
    const { fileURLToPath, pathToFileURL } = await import("node:url")
    const here = fileURLToPath(new URL("..", import.meta.url))
    const script = `import(${JSON.stringify(pathToFileURL(join(here, "scripts", "native-packages.mjs")).href)}).then((m) => { try { m.took([{ name: "x" }], "1.0.0", { registry: ${JSON.stringify(registry)} }); console.log("answered") } catch (e) { console.log("refused: " + e.message) } })`
    // Asynchronously: the registry above is this process's server, and a
    // synchronous child would block the loop that has to answer it.
    const run = await new Promise((resolve) => execFile(process.execPath, ["-e", script], { encoding: "utf8", timeout: 15000 }, (error, stdout, stderr) => resolve({ error, stdout, stderr })))
    assert.ok(!run.error, `the preflight finished on its own (${run.error?.signal ?? run.error?.message}): ${run.stdout}${run.stderr}`)
    assert.match(run.stdout + run.stderr, /refused: .*(?:redirect|registry)/i)
  } finally {
    await new Promise((r) => server.close(r))
  }
})

test("the catalog generator builds its records with the plugin's own rules", async () => {
  // The vendor spells a size as a string, plants an id a request could not
  // ask for, wraps a name in a control character and a bidi override, repeats
  // an id, and names one __proto__. Everything except the list itself is the
  // live path's business: this asserts the generator's records are the ones
  // catalogOf would have made, not a looser read of the same body.
  const body = {
    code: 200,
    data: [
      { id: "strsizes", display_name: "Strings", context_window: "1000000", request_schema: { properties: { max_tokens: { maximum: "131072" } } } },
      { id: "ctrl", display_name: "Na‮me​", context_window: 1000 },
      { id: "bad\u0001id", display_name: "Bad", context_window: 1000 },
      { id: "dup", display_name: "First", context_window: 1000 },
      { id: "dup", display_name: "Second", context_window: 2000 },
      { id: "__proto__", display_name: "Proto", context_window: 1000 },
      null,
      "str",
      [1, 2],
      { display_name: "no id" },
    ],
  }
  const rows = await recordsOf(body)
  const byId = new Map(rows.map((r) => [r.id, r]))
  assert.deepEqual([...byId.keys()].sort(), ["ctrl", "dup", "strsizes"], "an uncleanable id, a magic id and a non-record are left out")
  assert.equal(byId.get("strsizes").context, 1000000, "a size the vendor spells as a string is a size")
  assert.equal(byId.get("strsizes").maxOutput, 131072, "and so is its reply ceiling")
  // …but a size has to be *said* as a decimal, not as any string `Number` can swallow:
  // "0x100000" is 1048576 to `Number`, and the host would draw a context window the vendor
  // never stated. The balance road refuses these spellings; the size road must not be the one
  // road that trusts them (2026-12-31 review).
  const hexRows = await recordsOf({ data: [{ id: "hex", display_name: "Hex", context_window: "0x100000", request_schema: { properties: { max_tokens: { maximum: "0b10000" } } } }] })
  const hex = hexRows.find((r) => r.id === "hex")
  assert.ok(!Number.isFinite(hex.context) || hex.context <= 0, "a hex context is not a context window")
  assert.ok(!Number.isFinite(hex.maxOutput) || hex.maxOutput <= 0, "nor a hex reply ceiling")
  assert.ok((await recordsOf({ data: [{ id: "wide", display_name: "Wide", context_window: "１００００００" }] })).find((r) => r.id === "wide").context === 1000000, "a full-width size is the size it says")
  assert.equal(byId.get("dup").name, "Second", "a repeated id keeps the later record, as the run's map does")
  assert.equal(byId.get("ctrl").name, "ctrl", "a name carrying an invisible separator falls back to its id, as the keyed reader names it")
  assert.equal(await recordsOf({ code: 200, data: "nope" }), null, "an answer naming no list is no rows, not an empty list")
})

test("a 200 that says the day is still open is not a claim", async () => {
  // claimDenied knew the negated already-claimed wording but not the plain
  // statement of the open day, so a body carrying code:200 (or success:true)
  // beside 「今天还没有签到」 settled the day, magpie stopped asking and the
  // person lost the claim, while the card's row for that same sentence drew
  // 今天已领 off the boolean alone (2026-12-24 review; the row asks the shared
  // list now, pinned by the card test below).
  const p = await CodarPlugin()
  const read = (body) =>
    withFetch(
      {
        "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
        "/v1/daily-sign": { body },
      },
      async () => p.auth.checkin(auth),
    )
  for (const [label, body] of [
    ["Chinese, today", { code: 200, message: "今天还没有签到" }],
    ["Chinese, 尚未", { code: 200, data: { message: "尚未领取" } }],
    ["English", { code: 200, message: "You have not checked in today" }],
    ["English with a decimal", { code: 200, message: "You have not 1.5 checked in today" }],
    ["the success flag", { success: true, message: "还没有签到" }],
    ["a 400 saying the same", { code: 400, message: "今天还没有签到", data: { retry_after: 3600 } }],
    // the subject the vendor actually uses is the account or the person, not the day
    ["a person as subject", { code: 200, message: "你还没有签到" }],
    ["the formal you", { code: 200, message: "您还没有签到" }],
    ["an account as subject", { code: 200, data: { message: "账号还没有签到" } }],
    ["a demonstrative account", { code: 200, message: "该账号未签到" }],
    // a day claimed and then taken back is an open day on this road too (2026-12-27 re-review)
    ["a claim the sentence denies", { code: 200, data: { isSigned: true }, message: "没有今日已签到" }],
    ["a claim denied in English", { code: 200, data: { isSigned: true }, message: "not 今日已签到" }],
    // the negation walk's sentence split does not break on a decimal either
    ["an English sentence with a decimal", { code: 200, message: "not 10.0 今日已签到" }],
  ]) {
    const r = await read(body)
    assert.equal(r.outcome, "failed", `${label}: the day stated open is not a settled day`)
    assert.match(String(r.message ?? ""), /签到|领取|claim|checked/i, `${label}: and the vendor's own sentence survives`)
  }
  // the new subjects are subjects: a sentence about a class of users, a document or a
  // reward does not deny this account's day (2026-12-27 re-review — the list matched the
  // noun wherever it sat, and a landed day was reported open on both readers)
  for (const [label, message] of [
    ["a class of users", "新用户还没有签到"],
    ["a document", "用户协议未领取"],
    ["another reward", "您的奖励还未领取"],
    ["the free model, not the day", "你还没有领取免费模型"],
  ]) {
    const r = await read({ code: 200, data: { isSigned: true }, message })
    assert.equal(r.outcome, "claimed", `${label}: the denial belongs to another noun`)
  }
  // and the subject itself, however the sentence carries it (2026-12-27 re-review: the first
  // anchoring lost a mid-clause subject, a possessive and anything inside brackets)
  for (const message of [
    "你今天还没有签到",
    "今日您还没有签到",
    "您的账号还没有签到",
    "所以账号还没有签到",
    "您还没有签到哈",
    "（您还没有签到）",
    "今日：还没有签到",
  ]) {
    const r = await read({ code: 200, data: { isSigned: true }, message })
    assert.equal(r.outcome, "failed", `${message}: this account's day is stated open`)
  }
  // the negated form the gate already knew still reads the same way
  const negated = await read({ code: 200, message: "You have not already claimed today" })
  assert.equal(negated.outcome, "failed", "a denied claim wording is still denied")
  // and a day that really landed is unaffected
  const landed = await read({ code: 200, message: "签到成功", data: { points: 50 } })
  assert.equal(landed.outcome, "claimed", "a success that is not denied is still a claim")
  // the day stated in one node outranks a denial in another, in either order: the
  // per-sentence walk vetoed its own claim, and the card's row already read the body whole
  // (2026-12-27 re-review)
  for (const body of [
    { code: 200, message: "今天还没有签到", data: { isSigned: false, message: "今日已领" } },
    { code: 200, message: "今日已领", data: { isSigned: false, message: "今天还没有签到" } },
    // the 400-beside-a-wait road is where the pair actually costs a day (2026-12-27 review)
    { code: 400, message: "今天还没有签到", data: { isSigned: false, message: "今日已领", retry_after: 3600 } },
    { code: 400, message: "今日已领", data: { isSigned: false, message: "今天还没有签到", retry_after: 3600 } },
  ]) {
    const r = await read(body)
    assert.equal(r.outcome, "done", `a stated claim wins over another node's denial: ${JSON.stringify(body)}`)
  }
})

test("the generator writes what it would serve, and says so", async () => {
  const body = { code: 200, data: [{ id: "only", display_name: "Na\u0007me", context_window: 1000, request_schema: { properties: { max_tokens: { maximum: 10 } } } }] }
  const { exit, logs, after } = await genRun({ body })
  assert.equal(exit, 0)
  assert.ok(logs.some((l) => l.includes("wrote 1 models")))
  const written = parseCatalog(after)
  assert.deepEqual(written, [...(await recordsOf(body))].map(({ rate, ...rest }) => rest),
    "the file holds exactly the records the live path would serve, but a model with no rate is written without one")
  // the control character is a folded-credential spelling, not a space to
  // clean: the record is written under its id, which is what the live path
  // serves for the same body (2026-12-24 review)
  assert.equal(written[0].name, "only", "a name carrying a control character is written as its id")
  // The file is read by people as much as by the plugin: its header says what
  // it is and how to regenerate it. --check compares records, so a run that
  // dropped the header would otherwise leave the committed file unreadable
  // prose-less on its next regeneration.
  assert.ok(after.startsWith("// catalog is Codar's model list"), "the file's own header is written")
  assert.match(after, /export const CATALOG = \[/)
})

test("the committed catalog is exactly what the generator would write for it", async () => {
  // The generator's header is kept verbatim so a regeneration of a current
  // file produces no diff at all. That only holds while the committed file's
  // header and the generator's copy are the same text: they drifted once (the
  // header was rewrapped by hand), and the next regeneration would have
  // rewritten the comment over an unchanged list.
  const { readFileSync } = await import("node:fs")
  const text = readFileSync(new URL("../lib/catalog.mjs", import.meta.url), "utf8")
  assert.equal(render(sortRows(parseCatalog(text))), text, "regenerating the committed catalog would change it")
})

test("the generator writes records in id order, whatever order the vendor used", async () => {
  // A vendor that reorders its list is not a change: the committed file is
  // sorted by id so the diff stays about models. The record set is the same,
  // only the order differs.
  const body = {
    code: 200,
    data: [
      { id: "zeta", display_name: "Z", context_window: 1 },
      { id: "alpha", display_name: "A", context_window: 1 },
      { id: "mike", display_name: "M", context_window: 1 },
    ],
  }
  const { exit, after } = await genRun({ body })
  assert.equal(exit, 0)
  assert.deepEqual(parseCatalog(after).map((r) => r.id), ["alpha", "mike", "zeta"], "the file is written in id order")
})

test("a generator run that cannot read the vendor writes nothing and does not say 'out of date'", async () => {
  const seeded = render(sortRows(await recordsOf({ code: 200, data: [{ id: "sentinel", display_name: "s", context_window: 1 }] })))
  for (const [label, opts] of [
    ["network failure", { body: undefined, throwOnFetch: true }],
    ["an HTML body", { body: "<html>maintenance</html>" }],
    ["an answer with no list", { body: { code: 200, message: "nope" } }],
    ["an empty list", { body: { code: 200, data: [] } }],
  ]) {
    const { exit, logs, after } = await genRun({ ...opts, seeded })
    assert.equal(exit, 2, `${label}: a failed read is exit 2, never the 1 that means "regenerate"`)
    assert.equal(after, seeded, `${label}: the committed fallback is left alone`)
    assert.equal(logs.some((l) => l.includes("catalog.mjs is out of date")), false, `${label}: and is not reported as stale`)
  }
})

test("an answer that states no context window is not written into the fallback", async () => {
  // Every model the vendor lists today states context_window. A record
  // without one means the field moved (renamed, or answered as null), and
  // writing it would put a model with no window at all into the committed
  // fallback — magpie would lower or refuse requests by a size the vendor
  // never gave — where the older file still carries the last real figure.
  // The run is "ask again" (2), not "out of date" (1), and it writes nothing.
  const windowless = { id: "windowless", display_name: "W", request_schema: { properties: { max_tokens: { maximum: 10 } } } }
  const seeded = render(sortRows(await recordsOf({ code: 200, data: [{ id: "kept", display_name: "K", context_window: 1 }] })))
  const { exit, logs, after } = await genRun({ body: { code: 200, data: [windowless] }, seeded })
  assert.equal(exit, 2, "a record with no window is a read failure, not a catalog")
  assert.equal(after, seeded, "the committed fallback is left as it was")
  assert.match(logs.join(" "), /context_window/, "and the message names the field")
  assert.match(logs.join(" "), /windowless/, "and the record")
  const checked = await genRun({ body: { code: 200, data: [windowless] }, seeded, argv: ["--check"] })
  assert.equal(checked.exit, 2, "--check does not call the file stale over an answer it cannot use")
})

test("the generator's --check compares values, not the bytes of the file", async () => {
  const body = { code: 200, data: [{ id: "m", display_name: "M", context_window: 1000, request_schema: { properties: { max_tokens: { maximum: 10 } } } }] }
  const seeded = render(await recordsOf(body))
  // same records, keys written in another order: prose, not drift
  const reordered = seeded.replace('"context": 1000,\n    "maxOutput": 10', '"maxOutput": 10,\n    "context": 1000')
  assert.notEqual(reordered, seeded, "the fixture really did reorder a record")
  assert.equal((await genRun({ body, argv: ["--check"], seeded: reordered })).exit, 0, "a reordered record is not a change")

  const drifted = seeded.replace('"context": 1000', '"context": 999')
  const moved = await genRun({ body, argv: ["--check"], seeded: drifted })
  assert.equal(moved.exit, 1, "a size that really moved is the 1 that means 'regenerate'")
  assert.ok(moved.logs.some((l) => l.startsWith("changed: m")), "and says which record moved")
})

test("a --check that cannot read the catalog file is exit 2, not 'out of date'", async () => {
  const body = { code: 200, data: [{ id: "m", context_window: 1000 }] }
  const missing = await genRun({ body, argv: ["--check"], seeded: undefined, out: "catalog.mjs" })
  // seeded: undefined means the file was never written at all
  assert.equal(missing.exit, 2, "a file we cannot read is a failure to read, not drift")
  const truncated = await genRun({ body, argv: ["--check"], seeded: "export const CATALOG = [ this is not json" })
  assert.equal(truncated.exit, 2, "and so is a file that does not parse")
  assert.equal(truncated.logs.some((l) => l.includes("catalog.mjs is out of date")), false)
  const noExport = await genRun({ body, argv: ["--check"], seeded: "// a file we did not write\n" })
  assert.equal(noExport.exit, 2, "and so is a file with no CATALOG export in it")
  const notAList = await genRun({ body, argv: ["--check"], seeded: "export const CATALOG = { \"id\": 1 }\n" })
  assert.equal(notAList.exit, 2, "and so is one whose export is not a list")
  assert.ok(notAList.logs.some((l) => l.includes("not a list")), "said as what it is, not as a crash")
})

test("a generator that cannot write the file says so, as exit 2", async () => {
  const { mkdtempSync } = await import("node:fs")
  const root = mkdtempSync(join(tmpdir(), "codar-gen-"))
  writeFileSync(join(root, "config.json"), JSON.stringify({ provider: { speedai: { token: mkToken({ username: "user_1", exp: Math.floor(Date.now() / 1000) + 86400 }) } } }))
  const logs = []
  try {
    const exit = await main({
      argv: ["node", "scripts/catalog.mjs"],
      env: { CODAR_HOME: root },
      // a directory that is not there: the write fails, and the run says so
      out: join(root, "missing-dir", "catalog.mjs"),
      fetchImpl: async () => new Response(JSON.stringify({ code: 200, data: [{ id: "m", context_window: 1 }] }), { status: 200 }),
      log: { log: (m) => logs.push(String(m)), error: (m) => logs.push(String(m)) },
    })
    assert.equal(exit, 2, "a failed write is exit 2")
    assert.ok(logs.some((l) => l.includes("cannot write")), "and names the file it could not write")
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

// a child process: ~1s here, and slower on a loaded Windows runner, where
// Bun's 5s default would flake for the same reason as the test above
test("a generator run whose plugin rules cannot be loaded is exit 2, not 'out of date'", { timeout: 30000 }, async () => {
  // The generator builds its records with the plugin's own catalogOf. If
  // lib/internal.mjs or lib/catalog.mjs is not beside the script (a broken checkout, a
  // partial copy), that import fails — and a module-loader stack with exit 1
  // would read as "the catalog is stale, regenerate it".
  const { mkdtempSync } = await import("node:fs")
  const root = mkdtempSync(join(tmpdir(), "codar-gen-"))
  writeFileSync(join(root, "config.json"), JSON.stringify({ provider: { speedai: { token: "t" } } }))
  // a fresh copy of the generator with no lib/ beside it: the import of the
  // plugin's rules is what fails, in a process that has not cached it
  const { cpSync } = await import("node:fs")
  const { fileURLToPath } = await import("node:url")
  const root2 = mkdtempSync(join(tmpdir(), "codar-gen-copy-"))
  try {
    const here2 = fileURLToPath(new URL("..", import.meta.url))
    cpSync(join(here2, "scripts"), join(root2, "scripts"), { recursive: true })
    const { spawnSync } = await import("node:child_process")
    const run = spawnSync(process.execPath, [join(root2, "scripts", "catalog.mjs"), "--check"], {
      env: { ...process.env, CODAR_HOME: root },
      encoding: "utf8",
    })
    assert.equal(run.status, 2, "a run that cannot load the plugin's rules exits 2")
    assert.match(run.stderr + run.stdout, /cannot read the plugin's catalog rules/, "and says so in words, not a loader stack")
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(root2, { recursive: true, force: true })
  }
})

test("an expired token checks anonymously instead of stopping the gate", async () => {
  // The endpoint is public (measured 2026-12-07), so a credential that has run
  // out is strictly worse than none. A maintainer's machine answered exit 2
  // "could not check" for it, with the public read never attempted and nothing
  // to do with drift (measured 2026-12-15: ~/.codar/config.json named a token
  // that had expired, so the weekly gate and the release gate were both dark).
  const expiredKey = mkToken({ username: "user_1", exp: Math.floor(Date.now() / 1000) - 3600 })
  const auths = []
  const { exit, logs, after } = await genRun({
    token: expiredKey,
    argv: ["--check"],
    fetchImpl: async (_u, init) => {
      auths.push(String(init?.headers?.Authorization ?? ""))
      return new Response(JSON.stringify({ code: 200, data: [{ id: "m1", display_name: "M1", context_window: 1000, max_tokens: { maximum: 100 }, protocol: { type: "openai_chat_completions" } }] }), { status: 200, headers: { "Content-Type": "application/json" } })
    },
  })
  // The discriminating assertion is the request: the refusal this replaces
  // returned before fetch, so a broken fallback reads as zero auths here.
  // (The scratch directory has no catalog to compare against, so the verdict is
  // that unrelated failure — this test is about the credential, not the diff.)
  assert.equal(auths.length, 1, `the anonymous read never happened: ${JSON.stringify(logs)}`)
  assert.equal(auths.some((a) => a.includes(expiredKey)), false, "and the dead token was not sent")
  assert.ok(logs.some((l) => /has expired, so this read is anonymous/.test(l)), `the skip is said: ${JSON.stringify(logs)}`)
  assert.equal(logs.some((l) => /has expired: open Codar to let it renew/.test(l)), false, "and it did not take the old refusing road")
  assert.equal(after, null, "--check writes nothing")
  assert.equal(typeof exit, "number", "the run settled")
})

test("the generator never sends, or prints, a token it cannot put in a header", async () => {
  // A token with a newline, a CR or a NUL inside it is refused by fetch with
  // the whole header — the token — quoted in its error, which the generator
  // used to print. It now applies the sign-in's own gate (tokenOf) first.
  const { mkdtempSync } = await import("node:fs")
  const secret = "eyJhbGciOiJIUzI1NiJ9.FAKE"
  for (const bad of [`${secret}\nSECRET.sig`, `${secret}\rSECRET.sig`, `${secret}\u0000SECRET.sig`, `${secret}中SECRET.sig`]) {
    const root = mkdtempSync(join(tmpdir(), "codar-gen-"))
    writeFileSync(join(root, "config.json"), JSON.stringify({ provider: { speedai: { token: bad } } }))
    const logs = []
    let sent = 0
    try {
      const exit = await main({
        argv: ["node", "scripts/catalog.mjs", "--check"],
        env: { CODAR_HOME: root },
        out: join(root, "catalog.mjs"),
        // the real fetch's behaviour: it refuses the header by quoting it
        fetchImpl: async (_u, init) => {
          sent++
          throw new TypeError(`Headers.append: "${init.headers.Authorization}" is an invalid header value.`)
        },
        log: { log: (m) => logs.push(String(m)), error: (m) => logs.push(String(m)) },
      })
      assert.equal(exit, 2, "an unsendable token is a read failure")
      assert.equal(sent, 0, "and is never handed to fetch")
      assert.equal(logs.some((l) => l.includes("SECRET") || l.includes(secret)), false, `no part of the token is printed: ${JSON.stringify(logs)}`)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }
})

test("a generator fetch error that names the token has the token cut", async () => {
  const { mkdtempSync } = await import("node:fs")
  const token = mkToken({ username: "u", exp: Math.floor(Date.now() / 1000) + 3600 })
  const root = mkdtempSync(join(tmpdir(), "codar-gen-"))
  writeFileSync(join(root, "config.json"), JSON.stringify({ provider: { speedai: { token } } }))
  const logs = []
  try {
    const exit = await main({
      argv: ["node", "scripts/catalog.mjs", "--check"],
      env: { CODAR_HOME: root },
      out: join(root, "catalog.mjs"),
      fetchImpl: async (_u, init) => {
        throw new TypeError(`refused ${init.headers.Authorization}`)
      },
      log: { log: (m) => logs.push(String(m)), error: (m) => logs.push(String(m)) },
    })
    assert.equal(exit, 2)
    assert.equal(logs.some((l) => l.includes(token)), false, "the token never reaches the output")
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("the generator reads the public endpoint when the machine has no token", async () => {
  const { mkdtempSync, readFileSync } = await import("node:fs")
  const root = mkdtempSync(join(tmpdir(), "codar-gen-"))
  const logs = []
  const out = join(root, "catalog.mjs")
  // one real record, trimmed to the fields the generator reads (a thin stub
  // without context_window fails the generator's own shape check, which is a
  // different refusal than the one this test is about)
  const answer = JSON.stringify({ object: "list", data: [{"context_window": 1000000, "input_modalities": ["text", "image"], "output_modalities": ["text"], "protocol": {"type": "openai_chat_completions", "method": "POST", "path": "/v1/chat/completions", "authentication": "bearer", "headers": {}}, "request_schema": {"type": "object", "allOf": [{"if": {"required": ["stream_options"], "properties": {"stream_options": {}}}, "then": {"required": ["stream"], "properties": {"stream": {"const": true}}}}, {"if": {"required": ["top_logprobs"], "properties": {"top_logprobs": {}}}, "then": {"required": ["logprobs"], "properties": {"logprobs": {"const": true}}}}, {"if": {"required": ["tool_choice"], "properties": {"tool_choice": {"anyOf": [{"const": "required"}, {"type": "object"}]}}}, "then": {"not": {"required": ["reasoning_effort"]}, "required": ["thinking"], "properties": {"thinking": {"required": ["type"], "properties": {"type": {"const": "disabled"}}}}}}], "required": ["model", "messages"], "properties": {"stop": {"oneOf": [{"type": "string"}, {"type": "array", "items": {"type": "string"}, "maxItems": 16}]}, "model": {"type": "string", "const": "auto"}, "tools": {"type": "array", "items": {"type": "object", "required": ["type", "function"], "properties": {"type": {"enum": ["function"], "type": "string"}, "function": {"type": "object", "required": ["name"], "properties": {"name": {"type": "string", "pattern": "^[a-zA-Z0-9_-]+$", "maxLength": 128, "minLength": 1}, "parameters": {"type": "object"}, "description": {"type": "string"}}, "additionalProperties": false}}, "additionalProperties": false}}, "top_p": {"type": "number", "maximum": 1, "exclusiveMinimum": 0}, "stream": {"type": "boolean"}, "user_id": {"type": "string", "pattern": "^[a-zA-Z0-9_-]+$", "maxLength": 512}, "logprobs": {"type": "boolean"}, "messages": {"type": "array", "items": {"oneOf": [{"type": "object", "required": ["role", "content"], "properties": {"name": {"type": "string"}, "role": {"enum": ["system"], "type": "string"}, "content": {"type": "string"}}, "additionalProperties": false}, {"type": "object", "required": ["role", "content"], "properties": {"name": {"type": "string"}, "role": {"enum": ["user"], "type": "string"}, "content": {"anyOf": [{"type": "string"}, {"type": "array", "items": {"oneOf": [{"type": "object", "required": ["type", "text"], "properties": {"text": {"type": "string"}, "type": {"enum": ["text"], "type": "string"}}, "additionalProperties": false}, {"type": "object", "required": ["type", "image_url"], "properties": {"type": {"enum": ["image_url"], "type": "string"}, "image_url": {"type": "object", "required": ["url"], "properties": {"url": {"type": "string", "minLength": 1}, "detail": {"enum": ["low", "high", "original", "auto"], "type": "string"}}, "additionalProperties": false}}, "additionalProperties": false}]}, "minItems": 1}]}}, "additionalProperties": false}, {"type": "object", "required": ["role"], "properties": {"name": {"type": "string"}, "role": {"enum": ["assistant"], "type": "string"}, "content": {"anyOf": [{"type": "string"}, {"type": "null"}]}, "tool_calls": {"type": "array", "items": {"type": "object", "required": ["id", "type", "function"], "properties": {"id": {"type": "string"}, "type": {"enum": ["function"], "type": "string"}, "function": {"type": "object", "required": ["name", "arguments"], "properties": {"name": {"type": "string"}, "arguments": {"type": "string"}}, "additionalProperties": false}}, "additionalProperties": false}}, "reasoning_content": {"type": ["string", "null"]}}, "additionalProperties": false}, {"type": "object", "required": ["role", "content", "tool_call_id"], "properties": {"name": {"type": "string"}, "role": {"enum": ["tool"], "type": "string"}, "content": {"anyOf": [{"type": "string"}, {"type": "array", "items": {"oneOf": [{"type": "object", "required": ["type", "text"], "properties": {"text": {"type": "string"}, "type": {"enum": ["text"], "type": "string"}}, "additionalProperties": false}, {"type": "object", "required": ["type", "image_url"], "properties": {"type": {"enum": ["image_url"], "type": "string"}, "image_url": {"type": "object", "required": ["url"], "properties": {"url": {"type": "string", "minLength": 1}, "detail": {"enum": ["low", "high", "original", "auto"], "type": "string"}}, "additionalProperties": false}}, "additionalProperties": false}]}, "minItems": 1}]}, "tool_call_id": {"type": "string", "minLength": 1}}, "additionalProperties": false}]}, "minItems": 1}, "thinking": {"type": "object", "required": ["type"], "properties": {"type": {"enum": ["enabled", "disabled"], "type": "string"}}, "additionalProperties": false}, "max_tokens": {"type": "integer", "maximum": 393216, "minimum": 1}, "temperature": {"type": "number", "maximum": 2, "minimum": 0}, "tool_choice": {"oneOf": [{"enum": ["none", "auto", "required"], "type": "string"}, {"type": "object", "required": ["type", "function"], "properties": {"type": {"enum": ["function"], "type": "string"}, "function": {"type": "object", "required": ["name"], "properties": {"name": {"type": "string", "pattern": "^[a-zA-Z0-9_-]+$", "maxLength": 128, "minLength": 1}}, "additionalProperties": false}}, "additionalProperties": false}]}, "top_logprobs": {"type": "integer", "maximum": 20, "minimum": 0}, "stream_options": {"type": "object", "required": [], "properties": {"include_usage": {"type": "boolean"}}, "additionalProperties": false}, "response_format": {"type": "object", "required": ["type"], "properties": {"type": {"enum": ["text", "json_object"], "type": "string"}}, "additionalProperties": false}, "reasoning_effort": {"enum": ["none", "low", "high", "max"], "type": "string"}}, "additionalProperties": false}, "id": "auto"}] })
  const run = (argv, env, status = 200) =>
    main({
      argv: ["node", "scripts/catalog.mjs", ...argv],
      env,
      out,
      fetchImpl: async () => new Response(status === 200 ? answer : "{}", { status }),
      log: { log: (m) => logs.push(m), error: (m) => logs.push(m) },
    })
  try {
    // A fresh clone has no config, and the endpoint is public (measured
    // 2026-12-07): the gate must run anyway, or the one gate CI cannot run is
    // also the one a checkout cannot run. Generating and then checking the
    // same tree proves the read went through.
    assert.equal(await run([], { CODAR_HOME: join(root, "absent") }), 0, "no config file still reads the vendor")
    assert.equal(await run(["--check"], { CODAR_HOME: join(root, "absent") }), 0, "and the file it wrote checks clean")
    assert.equal(logs.some((l) => l.includes("sign in once")), false, "an anonymous run does not ask anyone to sign in")
    // a config with no token is the same case: read anonymously, do not refuse
    writeFileSync(join(root, "config.json"), JSON.stringify({ provider: { speedai: { token: "" } } }))
    assert.equal(await run(["--check"], { CODAR_HOME: root }), 0, "a config with no token reads anonymously")
    // a config that cannot be parsed is still the person's to fix: reading past
    // it would silently check anonymously when they meant to check as them
    writeFileSync(join(root, "config.json"), "{not json")
    assert.equal(await run(["--check"], { CODAR_HOME: root }), 2, "a config that is not JSON")
    assert.ok(logs.some((l) => l.includes("remove it to check anonymously")), "and says how to go on")
    // a vendor that starts refusing anonymous reads says the one thing that
    // would go on: sign in once
    assert.equal(await run(["--check"], { CODAR_HOME: join(root, "absent") }, 401), 2, "an anonymous refusal")
    assert.ok(logs.some((l) => l.includes("no longer answers this without a token")), "and names the fix")
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

// Round 19: the four gaps a full review found in code that was green.
test("a wording the plugin has never seen is still the day already claimed", async () => {
  // "already claimed" used to be one Chinese sentence, tested against the card's
  // copy — already cut at 400 characters. Both halves of that were holes:
  // a vendor answering in English ("You can only claim once every 24 hours")
  // read as a plain refusal, and magpie then retried the claim every 30
  // minutes while the card said it failed. The answer's own retry_after is
  // the other statement of the same fact: a 400 that still knows when the
  // next claim opens is a day already claimed, whatever it says in words.
  const p = await CodarPlugin()
  const read = (body) =>
    withFetch(
      {
        "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
        "/v1/daily-sign": { body },
      },
      async () => p.auth.checkin(auth),
    )
  const openDayMisses = []
  for (const [label, body] of [
    ["English words", { code: 400, message: "You can only claim once every 24 hours" }],
    ["a plain 400 with a wait", { code: 400, data: { retry_after: 3600 } }],
    ["the sentence buried past the card's cut", { code: 400, message: "x".repeat(600) + "24小时内仅可领取一次", data: { retry_after: 60 } }],
    // …and with no wait to fall back on, so it is the un-truncated words that
    // have to say it: the card's copy is cut at 400 characters, and this
    // sentence sits at 601.
    ["buried, with no wait either", { code: 400, message: "x".repeat(600) + "24小时内仅可领取一次" }],
    // the bare 领 with its aspect particle, and the English orderings the card's list
    // had and the hook's did not: 「今日已领了」 settled for the row while the hook asked
    // again, and 「Today is claimed.」 the other way round (2026-12-26 review — the lists
    // are one list now, so every shape in this loop is also the row's answer)
    ["领 with 了", { code: 200, message: "今日已领了", data: { retry_after: 3600 } }],
    ["领 with 完", { code: 200, message: "今天已领完", data: { retry_after: 3600 } }],
    ["English, day first", { code: 200, message: "Today is claimed.", data: { retry_after: 3600 } }],
    ["English, verb first", { code: 200, message: "Claimed already", data: { retry_after: 3600 } }],
    ["a claim with no day subject", { code: 200, message: "已经领取过了", data: { retry_after: 3600 } }],
    ["the day's own 打卡", { code: 200, message: "今日已打卡", data: { retry_after: 3600 } }],
  ]) {
    const r = await read(body)
    if (r.outcome !== "done") openDayMisses.push(`${label}: wanted done, got ${r.outcome}`)
    if (!(r.until > Date.now())) openDayMisses.push(`${label}: and it says when the window opens again`)
  }
  assert.deepEqual(openDayMisses, [], "every claimed day reads as claimed and names the window")
  // the other side of the same rule: a day that stated itself claimed keeps that
  // statement against a denial about something else in the body. The first version
  // of the open-day list had no subject, so 「今天已签到，昨天还没签到」 and "Checked in
  // successfully. The bonus is not claimed yet." read as an open day, and magpie
  // retried a claim that had landed (2026-12-24 re-review; both clause orders
  // measured beside a 400 with a wait).
  const misses = []
  for (const [label, body, want] of [
    ["claim first", { code: 400, message: "今天已签到，昨天还没签到", data: { retry_after: 86000 } }, "done"],
    ["claim last", { code: 400, message: "昨天还没签到，今天已签到", data: { retry_after: 86000 } }, "done"],
    ["a reward still open", { code: 200, message: "签到成功，活动奖励还未领取" }, "claimed"],
    ["English, bonus aside", { code: 200, message: "Checked in successfully. The bonus is not claimed yet." }, "claimed"],
    // and the anchored refusal words leave a claim that mentions another thing's
    // absence alone (2026-12-24 re-review: bare 不存在 and `invalid` refused these)
    ["an aside with 不存在", { code: 200, message: "今日已签到，不存在重复领取" }, "done"],
    ["an aside with invalid", { code: 200, message: "Check-in successful. Invalid streaks are not counted." }, "claimed"],
    // The state tier names a *condition*, not this request's result, so a clause that
    // disclaims the condition is not a refusal of the day: 「签到成功，超时不算」 says the
    // timeout did not apply. The bare words over-reached until the 2026-12-25 review,
    // which measured each of these beside the card's row for the same body: the
    // check-in said failed and the row said 今天已领 — two readers, one question.
    ["a disclaimed 无效", { code: 200, message: "签到成功，无效时段不计入" }, "claimed"],
    ["a disclaimed 风控", { code: 200, message: "签到成功，未触发风控" }, "claimed"],
    ["a disclaimed 超时", { code: 200, message: "签到成功，超时不算" }, "claimed"],
    ["a disclaimed 频率", { code: 200, message: "今日已签到，频率限制未命中" }, "done"],
    ["a disclaimed 维护", { code: 200, message: "今天已签到，维护已完成" }, "done"],
    ["maintenance ended", { code: 200, message: "Checked in done, maintenance ended." }, "claimed"],
    ["an announcement, not a refusal", { code: 200, message: "维护公告已发布，今日签到成功" }, "claimed"],
    ["a window that does not bite", { code: 200, message: "维护窗口不影响今日，签到成功" }, "claimed"],
    // the negator and the condition separated by a quantified noun (「未触发任何限流」):
    // the before window was three characters wide, so this one clause was read as a
    // refusal while 「未触发风控」 two characters wide was not (2026-12-25 review).
    ["a negated 限流 with a 任何", { code: 200, message: "签到成功,未触发任何限流" }, "claimed"],
    // the condition noun heading some other thing: a rate, a measure, a removed
    // outlier, a raised threshold, a path in a link. The first cut read the word
    // wherever it sat, so every one of these refused a day that had landed
    // (2026-12-25 review, seven bodies).
    ["an error *rate*, not an error", { code: 200, message: "今日签到成功，错误率 0%" }, "claimed"],
    ["a busyness *measure*", { code: 200, message: "系统繁忙度较低，签到成功" }, "claimed"],
    ["removed outliers", { code: 200, message: "异常值已剔除，本次签到成功" }, "claimed"],
    ["a raised threshold", { code: 200, message: "限流阈值已提升，本次签到成功" }, "claimed"],
    ["an updated list", { code: 200, message: "风控名单已更新，今日签到成功" }, "claimed"],
    ["a path in a link", { code: 200, message: "详见 speedai.com/maintenance 页面，签到成功" }, "claimed"],
    ["an error *code* of 0", { code: 200, message: "错误码为 0，今日签到成功" }, "claimed"],
    ["a failure *rate*", { code: 200, message: "签到成功，失败率 0.1%" }, "claimed"],
    ["an English bonus aside", { code: 200, message: "Checked in successfully. The bonus is not claimed today." }, "claimed"],
    ["maintenance that ended before the word", { code: 200, message: "签到成功，系统已结束维护" }, "claimed"],
    ["a limit lifted before the word", { code: 200, message: "签到成功，已解除限流" }, "claimed"],
    // A sentence about something else's absence is not the day's own denial either:
    // the day-open list carried a bare 领 for one release, which read 「今天没有领券入口」
    // as "today is unclaimed" and retried a landed day (2026-12-25 review).
    ["a marketing aside", { code: 200, message: "今天没有领券入口" }, "claimed"],
    ["a 领导 aside", { code: 200, message: "今日没有领导签字" }, "claimed"],
    // the seven-character blacklist this list first used named 券/导/衔/卡/花/奖/先 and let
    // through 领略, 领队, 领号, 领工资; the rule is now "any following Han character makes it
    // a noun", which costs only the genuinely ambiguous 「今天没领完」 (2026-12-25 review)
    ["a 领略 aside", { code: 200, message: "今天没有领略过这种" }, "claimed"],
    ["a 领队 aside", { code: 200, message: "今天没有领队带队" }, "claimed"],
    ["a 领号 aside", { code: 200, message: "今天没领号" }, "claimed"],
    // the acted-clause window used to read ten characters straight across punctuation, so
    // a *second* clause lent the first one its verb: 拦截已停止, 无法核实, 不可忽略 and
    // （未停止重试） all refused an aside (2026-12-26 review, nine bodies). A verb that is
    // itself denied (未被命中, 不会命中) or nominalised (触发器) says nothing either.
    ["a stopped interceptor next clause", { code: 200, message: "签到成功，风控名单已更新，拦截已停止" }, "claimed"],
    // a negation anywhere in the clause, not two characters away: the passive forms
    // 「不会被触发」/「没有被触发」 are how a vendor says a condition did not apply
    ["a passive denial at distance", { code: 200, message: "签到成功，限流阈值不会被触发" }, "claimed"],
    ["a perfect passive denial", { code: 200, message: "签到成功，限流阈值并没有被触发" }, "claimed"],
    ["a switch that is not on", { code: 200, message: "签到成功，限流未开启" }, "claimed"],
    ["a bracketed noun with its own negation", { code: 200, message: "签到成功，未开启《限流》" }, "claimed"],
    // a number that only modifies something else is a measure: 「错误率 100% 的样本已剔除」
    // and 「失败率百分之百可控」 say what was done to the rate, not that it refused
    ["a percentage used as a modifier", { code: 200, message: "今日签到成功，错误率 100% 的样本已剔除" }, "claimed"],
    ["a rate that is under control", { code: 200, message: "今日签到成功，失败率百分之百可控" }, "claimed"],
    // a decimal point is not a full stop: 「已处理 3.5 个限流」 is one clause about a count
    ["a lifted count with a decimal", { code: 200, message: "签到成功，已处理 3.5 个限流" }, "claimed"],
    // a disclaimer written after a closing bracket, the same clause: the pair wraps the
    // noun, it does not end it (2026-12-26 re-review; the edge class is shared now)
    ["a disclaimer past a closing bracket", { code: 200, message: "签到成功，「限流」已解除" }, "claimed"],
    // the label colon is crossed only right behind the noun: 「风控名单已更新:拦截已停止」
    // has already been predicated before the colon, so what follows belongs to something
    // else — the same sentence written with a comma (2026-12-27 re-review)
    ["a predicate, then a colon", { code: 200, message: "签到成功，风控名单已更新:拦截已停止" }, "claimed"],
    ["a raised threshold, then a colon", { code: 200, message: "签到成功，限流阈值已提升：已触发" }, "claimed"],
    // an English denial standing after the noun: 「the quota is not exhausted」 says the
    // condition was not there, and only the before-window knew how to hear it
    ["an English condition denied after the noun", { code: 200, message: "the quota is not exhausted today" }, "claimed"],
    ["a hit that did not happen", { code: 200, message: "签到成功，风控名单未被命中" }, "claimed"],
    ["a hit that will not", { code: 200, message: "签到成功，限流阈值不会命中" }, "claimed"],
    ["a trigger that is a noun", { code: 200, message: "签到成功，限流阈值触发器状态正常" }, "claimed"],
    ["a bracketed aside", { code: 200, message: "签到成功，限流阈值已提升（未停止重试）" }, "claimed"],
    ["a confirmed rate", { code: 200, message: "签到成功，错误率已确认，无法核实" }, "claimed"],
    // the same sentence with the label colon, which is the form that reaches the skip:
    // across a comma the second clause is never read at all, so only the colon body asks
    // whether 无法核实 demotes the verb (2026-12-26 re-review)
    ["a confirmed rate across a label colon", { code: 200, message: "签到成功，错误率已确认：无法核实" }, "claimed"],
    // the tier says the condition is normal in either width: 「限流正常」 used to refuse
    // while 「限流阈值正常」 did not (2026-12-27 re-review)
    ["a condition reported normal", { code: 200, message: "签到成功，限流正常" }, "claimed"],
    // a bracket holding the noun's own denial is the denial said with brackets:
    // 「限流（未触发）」 is 「限流未触发」, and the compound twin already read it that way
    // (2026-12-27 re-review: the two differed by whether the noun carried 阈值)
    ["a denial inside brackets", { code: 200, message: "签到成功，限流（未触发）" }, "claimed"],
    ["a lifting inside brackets", { code: 200, message: "签到成功，限流（已解除）" }, "claimed"],
    ["a condition never counted", { code: 200, message: "签到成功，风控未统计" }, "claimed"],
    // the bare noun reaches the same walk the compound noun does: the particles between a
    // negator and its verb are not a new predicate (2026-12-27 re-review)
    ["a bare noun that will not fire", { code: 200, message: "签到成功，限流不会被触发" }, "claimed"],
    ["a bare noun never hit", { code: 200, message: "签到成功，风控未被拦截" }, "claimed"],
    ["a bare noun unable to fire", { code: 200, message: "签到成功，限流未能触发" }, "claimed"],
    // a rule stated in the negative says nothing about the day: the attempt is capped, and
    // the hook's scan must not call that 「今天还没领」 (2026-12-27 re-review)
    ["a negated rule before the day's own claim", { code: 200, message: "不能重复领取，今日已领" }, "done"],
    // the lift words end a clause, not the message: one more reassurance behind a comma is
    // still the same aside (2026-12-27 re-review: the first cut demanded the end of the string)
    ["a normal state, then another comfort", { code: 200, message: "签到成功，限流正常，服务良好" }, "claimed"],
    ["a normal state, then the lifting", { code: 200, message: "签到成功，限流正常，已解除" }, "claimed"],
    ["a condition reported controllable", { code: 200, message: "签到成功，限流风险可控" }, "claimed"],
    ["a limit said irrelevant", { code: 200, message: "签到成功，限流不相干" }, "claimed"],
    // a figure after the lift word is still the end of that clause
    ["a normal state with a figure", { code: 200, message: "签到成功，限流正常50%" }, "claimed"],
    // the bracket's denial may be worded with adverbs or more than one verb (2026-12-27
    // re-review: the first cut allowed one optional 已/尚 before the negator only)
    ["a denial with an adverb", { code: 200, message: "签到成功，限流（暂未触发）" }, "claimed"],
    ["two denials in one bracket", { code: 200, message: "签到成功，限流（未触发、未命中）" }, "claimed"],
    ["a denial with an object", { code: 200, message: "签到成功，限流（未触发任何限制）" }, "claimed"],
    ["a denial, then a reassurance", { code: 200, message: "签到成功，限流（没有触发，也没有命中）" }, "claimed"],
    // the bracket is read as one clause: its second denial is still the first negator's
    // doing, even though the negator sits too far back for the walk to see it
    ["two denials under one negator", { code: 200, message: "签到成功，限流（不触发也不命中）" }, "claimed"],

    // a verb about another subject, a possibility or the past does not put this condition
    // back (2026-12-27 re-review: the whole tail was scanned)
    ["another request might fire", { code: 200, message: "签到成功，限流已解除，其他请求可能触发" }, "claimed"],
    // a later clause about this request's own machinery puts the condition back: the topic
    // nouns a previous round listed (阈值, 名单, 规则, 请求, 系统) are what fired, not another
    // subject (2026-12-27 re-review)
    ["the threshold fires", { code: 200, message: "限流已解除，阈值已触发" }, "failed"],
    ["the block list turns on", { code: 200, message: "限流已解除，黑名单生效" }, "failed"],
    ["this request fired", { code: 200, message: "限流已解除，本次请求已触发" }, "failed"],
    ["this user fired", { code: 200, message: "限流已解除，该用户已触发" }, "failed"],
    ["the system intercepted", { code: 200, message: "限流已解除，系统触发拦截" }, "failed"],
    ["another rule turns on", { code: 200, message: "签到成功，限流已解除，拦截规则已开启" }, "failed"],
    ["the cooling window is on", { code: 200, message: "限流已解除，冷却时间生效" }, "failed"],
    // a reassurance about data, not about the condition
    ["busy, no data lost", { code: 200, message: "系统繁忙（未发生数据丢失）" }, "failed"],
    ["it fired in the past", { code: 200, message: "签到成功，限流已解除。之前触发过" }, "claimed"],
    ["a half-width stop ends the lift", { code: 200, message: "签到成功，限流正常.服务良好" }, "claimed"],
    ["a 才怪 about someone else's claim", { code: 200, message: "签到成功，限流正常，说它触发才怪" }, "claimed"],
    ["a trigger that is yet to come", { code: 200, message: "签到成功，限流已解除，明天触发" }, "claimed"],
    ["a trigger that is yet to come, later", { code: 200, message: "签到成功，限流已解除，稍后触发" }, "claimed"],
    ["a quota that would fire", { code: 200, message: "签到成功，限流已解除，配额会触发" }, "claimed"],
    ["a quota that can fire", { code: 200, message: "签到成功，限流已解除，配额能触发" }, "claimed"],

    // the bracket may name its own subject, hold spaces, or reassure with a lift
    ["a bracket naming its own noun", { code: 200, message: "签到成功，限流（限流未触发）" }, "claimed"],
    ["a bracket naming the block", { code: 200, message: "签到成功，限流（风控未命中）" }, "claimed"],
    ["a bracket naming the system", { code: 200, message: "签到成功，限流（系统未开启）" }, "claimed"],
    ["a bracket with spaces", { code: 200, message: "签到成功，限流（未 触 发）" }, "claimed"],
    ["a bracket with a bare negator", { code: 200, message: "签到成功，限流（未、未触发）" }, "claimed"],
    ["a bracket with a version", { code: 200, message: "签到成功，限流（未触发 v1.2）" }, "claimed"],
    ["a bracket with a lift in it", { code: 200, message: "签到成功，限流（未触发,限流正常）" }, "claimed"],
    ["a bracket that never fired", { code: 200, message: "签到成功，限流（从未触发）" }, "claimed"],
    ["a bracket that none of them fired", { code: 200, message: "签到成功，限流（均未触发）" }, "claimed"],
    // the open-day subject's fillers
    ["a filler, 也", { code: 200, message: "您的账号也还没有签到" }, "failed"],
    ["a filler, 根本", { code: 200, message: "账号根本未签到" }, "failed"],
    ["a filler, 目前", { code: 200, message: "账号目前未签到" }, "failed"],
    ["a filler, 暂时", { code: 200, message: "账号暂时未签到" }, "failed"],
    ["a filler, 完全", { code: 200, message: "账号完全未签到" }, "failed"],
    ["a filler, 仍", { code: 200, message: "账号仍没有签到" }, "failed"],
    ["a filler, 已", { code: 200, message: "账户已未签到" }, "failed"],
    ["a filler, 早", { code: 200, message: "账号早未签到" }, "failed"],
    ["a filler, 的", { code: 200, message: "账号的未签到" }, "failed"],
    ["a filler, 都", { code: 200, message: "账号都未签到" }, "failed"],
    ["a filler, 并", { code: 200, message: "账号并未签到" }, "failed"],
    // the open-day subject's modifiers: a class is another noun, the demonstrative is this one
    ["a class of users, two characters", { code: 200, message: "新注册用户还没有签到" }, "claimed"],
    ["every user", { code: 200, message: "每位用户还没有签到" }, "claimed"],
    ["all users", { code: 200, message: "所有用户还没有签到" }, "claimed"],
    ["an ordinary user", { code: 200, message: "普通用户还没有签到" }, "claimed"],
    ["a registered account", { code: 200, message: "注册账号还没有签到" }, "claimed"],
    ["a class that already claimed elsewhere", { code: 200, message: "已领取用户还未签到" }, "claimed"],
    ["this account, open", { code: 200, message: "这个账号还没有签到" }, "failed"],
    ["the same day, an adverb", { code: 200, message: "今日依旧未签到" }, "failed"],
    ["the same day, an ideographic comma", { code: 200, message: "今日、还没有签到" }, "failed"],
    ["a meeting", { code: 200, message: "签到成功，限流已解除，会议已触发" }, "claimed"],
    ["a session", { code: 200, message: "签到成功，限流已解除，会话已开启" }, "claimed"],
    ["a reassurance about the data", { code: 200, message: "签到成功，限流（未影响数据）" }, "claimed"],
    ["advice that opens with 不", { code: 200, message: "签到成功，不 用重复领取" }, "claimed"],
    // the bracket is not a narrower reading of the same clause: it takes the same lifts
    // (2026-12-27 re-review: 「限流基本正常」 was an aside while 「限流（基本正常）」 refused)
    ["a channel closed", { code: 200, message: "签到成功，限流（通道已关闭）" }, "claimed"],
    // 拦截 is the verb this condition performs, not one of its nouns: 拦截 in
    // LIMIT_NOUNS let the lift head name it, so a bracket saying "interception is
    // normal" read as an aside — the opposite of the bare-verb veto above, and the
    // reading the sweep had been told was an arm shadow when it was load-bearing
    // (2026-12-31 re-review). A machinery noun beside a lift verb still lifts:
    // 「（拦截规则已关闭）」 above.
    ["interception stated normal", { code: 200, message: "签到成功，限流（拦截正常）" }, "failed"],
    ["interception stated controllable", { code: 200, message: "签到成功，限流（拦截可控）" }, "failed"],
    ["the interception rule stated normal", { code: 200, message: "签到成功，限流（拦截规则正常）" }, "failed"],
    // …and the rule named after the verb does not buy the lift back either:
    // 「（规则已关闭）」 lifts, 「（拦截规则已关闭）」 refuses, because the bracket still
    // says the blocking verb. That is the cheap side of a sentence nobody has
    // seen from the vendor, pinned as measured (2026-12-31 re-review).
    ["the interception rule closed", { code: 200, message: "签到成功，限流（拦截规则已关闭）" }, "failed"],
    ["the rule closed, no verb", { code: 200, message: "签到成功，限流（规则已关闭）" }, "claimed"],
    ["a five-character noun prefix", { code: 200, message: "签到成功，限流（风控黑名单未命中）" }, "claimed"],
    // the clause arm reads a passive lift (「限流已被解除」); the bracket takes it too, and a
    // longer own noun does not stop being this noun's own (2026-12-27 re-review)
    ["a passive lift in a bracket", { code: 200, message: "签到成功，限流（通道被关闭）" }, "claimed"],
    ["a lift already done, in a bracket", { code: 200, message: "签到成功，限流（已被解除）" }, "claimed"],
    ["two own nouns in a bracket", { code: 200, message: "签到成功，限流（风控名单已清理）" }, "claimed"],
    ["a seven-character own noun", { code: 200, message: "签到成功，限流（风控黑名单策略未命中）" }, "claimed"],
    // the bracket's lift head is this condition's own vocabulary: a service, a channel or a
    // model of its own normal is not a lift (2026-12-28 re-review)
    ["a cached service of its own", { code: 200, message: "签到成功，限流（缓存服务正常）" }, "failed"],
    ["a payment channel of its own", { code: 200, message: "签到成功，限流（支付通道正常）" }, "failed"],
    ["the risk model normal", { code: 200, message: "签到成功，限流（风控模型正常）" }, "failed"],
    ["the whitelist normal", { code: 200, message: "签到成功，限流（白名单正常）" }, "failed"],
    ["the blacklist cleaned", { code: 200, message: "签到成功，限流（黑名单已清理）" }, "claimed"],
    ["the cooldown over", { code: 200, message: "签到成功，限流（冷却时间已结束）" }, "claimed"],
    // the head is this condition's nouns and adverbs in any order: 恢复正常 and 均已解除 are
    // the ordinary modifier lifts the closed vocabulary had refused (2026-12-28 re-review)
    ["lifted back to normal", { code: 200, message: "签到成功，限流（已恢复正常）" }, "claimed"],
    ["all lifted", { code: 200, message: "签到成功，限流（均已解除）" }, "claimed"],
    ["normal again", { code: 200, message: "签到成功，限流（恢复正常）" }, "claimed"],
    ["the restriction lifted", { code: 200, message: "签到成功，限流（限制已解除）" }, "claimed"],
    ["lifted automatically", { code: 200, message: "签到成功，限流（自动解除）" }, "claimed"],
    ["a state back to normal", { code: 200, message: "签到成功，限流（状态恢复正常）" }, "claimed"],
    ["the cooldown passed", { code: 200, message: "签到成功，限流（冷却已过）" }, "claimed"],
    ["the time is up", { code: 200, message: "签到成功，限流（时间已到）" }, "claimed"],
    ["the window passed, in the clause too", { code: 200, message: "签到成功，限流冷却时间已过" }, "claimed"],
    // the clause head names this condition too, and a word names the family it belongs to
    // (2026-12-28 re-review)
    ["a window in the bracket's own list", { code: 200, message: "签到成功，限流（窗口已过）" }, "claimed"],
    ["a deadline in the bracket's own list", { code: 200, message: "签到成功，限流（期限已到）" }, "claimed"],
    ["a validity window, named", { code: 200, message: "签到成功，限流（有效时间已过）" }, "claimed"],
    ["frequency, normal", { code: 200, message: "签到成功，频率（正常）" }, "claimed"],
    ["rate cap, normal", { code: 200, message: "签到成功，限频（正常）" }, "claimed"],
    ["rate cap, all lifted", { code: 200, message: "签到成功，限频（均已解除）" }, "claimed"],
    ["a window passed, in the clause", { code: 200, message: "签到成功，限流窗口已过" }, "claimed"],
    ["a degree with its count", { code: 200, message: "签到成功，频繁（调用次数均已解除）" }, "claimed"],
    ["a list removed", { code: 200, message: "签到成功，限流（名单已移除）" }, "claimed"],
    // 「错误名单」 is a compound noun (the error list), so the error is not claimed to be here
    ["an error list cleaned", { code: 200, message: "签到成功，错误名单已全部清理" }, "claimed"],
    // a rest word is scoped like a lift verb, a quota is the limit's own noun, and a space is
    // not an edge in either road (2026-12-28 re-review)
    ["a quota back", { code: 200, message: "签到成功，限流配额已恢复" }, "claimed"],
    ["a maintenance window passed, in the bracket", { code: 200, message: "签到成功，维护（窗口已过）" }, "claimed"],
    ["a maintenance window passed, in the clause", { code: 200, message: "签到成功，维护窗口已过" }, "claimed"],
    ["a degree whose count is named", { code: 200, message: "签到成功，频繁调用次数已解除" }, "claimed"],
    ["a window with a space, in the clause", { code: 200, message: "签到成功，限流 冷却 已过" }, "claimed"],
    // a space is not an edge in either road, of any width; a line break is (2026-12-28 re-review)
    ["a window with a full-width space", { code: 200, message: "签到成功，限流冷却　已过" }, "claimed"],
    ["a window with a tab", { code: 200, message: "签到成功，限流冷却	已过" }, "claimed"],
    ["a window with a full-width space, bracketed", { code: 200, message: "签到成功，限流（冷却　已过）" }, "claimed"],
    ["a window with a tab, bracketed", { code: 200, message: "签到成功，限流（冷却\t已过）" }, "claimed"],
    // a run of spaces is one space, in either road; a line break only at the bracket's edge is
    // not an edge inside it (2026-12-28 re-review)
    ["a window after a run of spaces", { code: 200, message: "签到成功，限流冷却     已过" }, "claimed"],
    ["a window after a run of spaces, bracketed", { code: 200, message: "签到成功，限流（冷却     已过）" }, "claimed"],
    ["a spaced denial", { code: 200, message: "签到成功，限流（未 触发）" }, "claimed"],
    ["a spaced denial, in the clause", { code: 200, message: "签到成功，限流未 触发" }, "claimed"],
    ["a line break at the bracket's edge", { code: 200, message: "签到成功，限流（黑名单已清理\n）" }, "claimed"],
    ["a line break between two denials", { code: 200, message: "签到成功，限流（未触发、\n未命中）" }, "claimed"],
    ["a version before the denial", { code: 200, message: "签到成功，限流（ v2.1 未触发）" }, "claimed"],
    // a run of spaces is not a window of four: the denial arm reads the space-free tail too,
    // and a CRLF that only wraps a bracket or a segment is trimmed like a line feed
    // (2026-12-28 re-review)
    ["a denied word after a long run of spaces", { code: 200, message: "签到成功，限流未     触发" }, "claimed"],
    ["a denied word after a long run of spaces, bracketed", { code: 200, message: "签到成功，限流（未     触发）" }, "claimed"],
    ["a CRLF wrapping a denial", { code: 200, message: "签到成功，限流（\r\n未触发）" }, "claimed"],
    ["a CRLF wrapping a lift", { code: 200, message: "签到成功，限流（冷却已过\r\n）" }, "claimed"],
    // the window noun and the verb list are one list per family, read by both roads
    // (2026-12-28 re-review)
    ["a busy system's validity window", { code: 200, message: "签到成功，系统繁忙有效时间已过" }, "claimed"],
    ["a busy system's validity window, bracketed", { code: 200, message: "签到成功，系统繁忙（有效时间已过）" }, "claimed"],
    ["the verb 移除 in the clause", { code: 200, message: "签到成功，限流已移除" }, "claimed"],
    ["the verb 修复 in the bracket", { code: 200, message: "签到成功，限流（已修复）" }, "claimed"],
    // a list cleaned says nothing about a busy system: 「超时缓存已清理」 cleans a cache, so
    // the timeout still stands — and the clause head is scoped so it reads that way
    // (2026-12-28 re-review). 「系统繁忙名单」 is a compound noun, so it claims nothing either way
    ["a cache cleaned beside a timeout", { code: 200, message: "签到成功，超时缓存已清理" }, "failed"],
    ["a list cleaned beside a limit", { code: 200, message: "签到成功，限流名单已清理" }, "claimed"],
    ["a busy system's list", { code: 200, message: "签到成功，系统繁忙名单已清理" }, "claimed"],
    ["another condition's own window", { code: 200, message: "签到成功，超时窗口已过" }, "claimed"],
    ["a rest word naming another subject", { code: 200, message: "签到成功，限流原因已恢复正常" }, "failed"],
    ["a rest word naming another subject, busy", { code: 200, message: "签到成功，系统繁忙业务已恢复正常" }, "failed"],
    ["a degree with no count, in the clause", { code: 200, message: "签到成功，频繁均已解除" }, "failed"],
    ["a head longer than the window", { code: 200, message: "签到成功，限流 xxxxxxxxxxxxx 已解除" }, "failed"],
    ["a verb that is not a lift verb", { code: 200, message: "签到成功，限流已发布" }, "failed"],
    ["a Latin subject word is not a version label", { code: 200, message: "签到成功，限流（gateway 未触发）" }, "failed"],
    // the clause takes the bracket's object rule for 发生/影响: 「未影响用户」 reassures about the
    // user, not about the limit (2026-12-28 re-review)
    ["a denial about another noun stays a refusal", { code: 200, message: "签到成功，限流未影响用户" }, "failed"],
    ["a denial about data loss stays a refusal", { code: 200, message: "签到成功，限流未发生数据丢失" }, "failed"],
    // a version or the condition's own Latin word sits beside a lift too, and a bare digit run
    // is not a version (2026-12-28 re-review)
    ["a version beside a lift", { code: 200, message: "签到成功，限流（v2.1 已解除）" }, "claimed"],
    ["a version beside a window", { code: 200, message: "签到成功，限流（v2.1 冷却已过）" }, "claimed"],
    ["this condition's Latin word beside a denial", { code: 200, message: "签到成功，限流（rate 未触发）" }, "claimed"],
    ["a hyphenated version label", { code: 200, message: "签到成功，限流（v2.1-beta 未触发）" }, "claimed"],
    ["a Latin word with a digit is not a version", { code: 200, message: "签到成功，限流（http2 未触发）" }, "failed"],
    // the Latin half of the label belongs to the limit's family only, and a stem was not a
    // word: 频率 says rate, 系统繁忙 does not borrow it (2026-12-28 re-review)
    ["a limit's Latin word beside an expiry", { code: 200, message: "签到成功，限流（quota 冷却已过）" }, "claimed"],
    ["the full spelling of a Latin label", { code: 200, message: "签到成功，限流（frequency 未触发）" }, "claimed"],
    ["a plural Latin label", { code: 200, message: "签到成功，限流（limits 未触发）" }, "claimed"],
    ["a two-word Latin label", { code: 200, message: "签到成功，限流（rate limit 未触发）" }, "claimed"],
    ["a word that merely starts with the label", { code: 200, message: "签到成功，限流（rated 未触发）" }, "failed"],
    ["a Latin label on another family", { code: 200, message: "签到成功，系统繁忙（rate 已解除）" }, "failed"],
    ["a Latin label on a timeout", { code: 200, message: "签到成功，超时（quota 均已解除）" }, "failed"],
    // a bare number is a numbered clause, and an address is not a version
    ["a numbered denial in a bracket", { code: 200, message: "签到成功，限流（2 未触发）" }, "claimed"],
    ["an address is not a version label", { code: 200, message: "签到成功，限流（10.10.0.1 未触发）" }, "failed"],
    ["a product name is not a version label", { code: 200, message: "签到成功，限流（v2ray 未触发）" }, "failed"],
    // a second bracket segment that is a lift with this qualifier answers like its clause twin
    // (2026-12-28 re-review)
    ["a denial then a lift in one bracket", { code: 200, message: "签到成功，限流（未发生数据，一切正常）" }, "claimed"],
    // the label rules hold in the clause as well, and a closing mark ends a clause only where a
    // bracket was opened (2026-12-28 re-review)
    ["a Latin label in the clause names another condition", { code: 200, message: "签到成功，系统繁忙 rate 已解除" }, "failed"],
    ["a Latin label in the clause on a timeout", { code: 200, message: "签到成功，超时 quota 未触发" }, "failed"],
    ["a full Latin label in the clause", { code: 200, message: "签到成功，限流 frequency 未触发" }, "claimed"],
    ["a two-word Latin label in the clause", { code: 200, message: "签到成功，限流 rate limit 未触发" }, "claimed"],
    ["a Latin label before a lift verb in the clause", { code: 200, message: "签到成功，限流 rate 已解除" }, "claimed"],
    ["a Latin label before a window in the clause", { code: 200, message: "签到成功，风控 limit 冷却已过" }, "claimed"],
    ["a stray closing mark does not end the clause", { code: 200, message: "签到成功，限流冷却已过）未解除" }, "failed"],
    ["an opened bracket does end the clause", { code: 200, message: "签到成功，限流（冷却已过）未解除" }, "claimed"],
    // 一切 is a lift qualifier for every family, not only the limit's
    ["everything is normal for a busy system", { code: 200, message: "签到成功，系统繁忙（一切正常）" }, "claimed"],
    // a bare number carries two dots at most; a `v` number does not
    ["four dots look like an address", { code: 200, message: "签到成功，限流（2.1.3.4 未触发）" }, "failed"],
    ["a v number may carry many dots", { code: 200, message: "签到成功，限流（v2.1.3.4.5 冷却已过）" }, "claimed"],
    // a closing mark with no opener is not an edge and not content; a Latin word in front of
    // the English disclaimer is the label or nothing (2026-12-28 re-review)
    ["a lift behind a stray closing mark", { code: 200, message: "签到成功，限流正常）已解除" }, "claimed"],
    ["a lift behind a rest word", { code: 200, message: "签到成功，限流正常已解除" }, "claimed"],
    ["an expiry and a lift in one clause", { code: 200, message: "签到成功，限流冷却已过）已解除" }, "claimed"],
    ["a closed bracket does not open a clause", { code: 200, message: "签到成功，（提示）限流冷却已过）未解除" }, "failed"],
    ["another word before the English disclaimer", { code: 200, message: "签到成功，限流 ip is not in effect" }, "failed"],
    ["a label before the English disclaimer", { code: 200, message: "签到成功，限流 rate is not in effect" }, "claimed"],
    ["a hyphenated Latin label", { code: 200, message: "签到成功，限流 rate-limit 未触发" }, "claimed"],
    ["an underscored Latin label, bracketed", { code: 200, message: "签到成功，限流（rate_limit 未触发）" }, "claimed"],
    ["a joined Latin label", { code: 200, message: "签到成功，限流 ratelimit 未触发" }, "claimed"],
    // the bracket road reads the English aside the way the clause does (2026-12-28 re-review)
    ["an English aside in a bracket", { code: 200, message: "签到成功，限流（rate is not in effect）" }, "claimed"],
    ["the bare English aside in a bracket", { code: 200, message: "签到成功，限流（is not in effect）" }, "claimed"],
    ["an English lift in a bracket", { code: 200, message: "签到成功，限流（rate is lifted）" }, "claimed"],
    ["a long label before the English aside", { code: 200, message: "签到成功，限流（rate limit is not in effect）" }, "claimed"],
    ["another word before the English aside in a bracket", { code: 200, message: "签到成功，限流（gateway is not in effect）" }, "failed"],
    // a label is one token before the disclaimer, however long (2026-12-28 re-review)
    ["a long label before the English disclaimer", { code: 200, message: "签到成功，限流 frequency is not in effect" }, "claimed"],
    ["a two-word label before the English disclaimer", { code: 200, message: "签到成功，限流 rate limit is not in effect" }, "claimed"],
    ["a hyphenated label before the English disclaimer", { code: 200, message: "签到成功，限流 rate-limit is not in effect" }, "claimed"],
    // the rest and expiry arms take the compound form too (2026-12-28 re-review)
    ["the compound lift after an expiry", { code: 200, message: "签到成功，限流冷却已过恢复正常" }, "claimed"],
    ["the compound lift behind a stray mark", { code: 200, message: "签到成功，限流正常）已恢复正常" }, "claimed"],
    ["the compound lift after another lift", { code: 200, message: "签到成功，限流正常已恢复正常" }, "claimed"],
    ["the compound lift after an expiry lift", { code: 200, message: "签到成功，限流冷却已过已恢复正常" }, "claimed"],
    ["a steady state reads as a lift", { code: 200, message: "签到成功，限流稳定" }, "claimed"],
    ["a negated steady state is not a lift", { code: 200, message: "签到成功，限流不稳定" }, "failed"],
    // the later look is a cap, not a window, so a verb behind a long bracket is still seen,
    // and 之后 is a later assertion rather than a future one (2026-12-28 re-review)
    ["an assertion behind a long English aside", { code: 200, message: "签到成功，限流（rate is not in effect）" + "z".repeat(24) + "已触发" }, "failed"],
    ["an assertion in a clause behind a long aside", { code: 200, message: "签到成功，限流（未触发），提示内容提示内容提示内容已触发" }, "failed"],
    ["an English aside with a qualifier", { code: 200, message: "签到成功，限流（rate is not in effect in the log）" }, "claimed"],
    ["a later assertion after 之后", { code: 200, message: "签到成功，限流（未触发）之后阈值已触发" }, "failed"],
    ["a later assertion after an English aside and 之后", { code: 200, message: "签到成功，限流（rate is not in effect）之后阈值已触发" }, "failed"],
    // the bound is a cap and not a claim of reach: past it the walk stops, and 今后 names
    // another time the way 将来 and 明天 do (2026-12-28 re-review)
    ["an assertion just past the bound", { code: 200, message: "签到成功，限流已解除，" + "提示".repeat(205) + "阈值已触发" }, "claimed"],
    ["an assertion well inside the bound", { code: 200, message: "签到成功，限流已解除，" + "提示".repeat(190) + "阈值已触发" }, "failed"],
    ["a future marker is not a later assertion", { code: 200, message: "签到成功，限流（未触发）今后阈值已触发" }, "claimed"],
    // the same veto in both alphabets: an English verb behind the disclaimer is still an
    // assertion, and the walk reads the clause with its spaces as well as without
    ["an English assertion behind the English aside", { code: 200, message: "签到成功，限流（rate is not in effect but triggered）" }, "failed"],
    ["an English assertion in the clause", { code: 200, message: "签到成功，限流 rate is not in effect but fired" }, "failed"],
    ["an English aside with a neutral tail", { code: 200, message: "签到成功，限流（rate is not in effect in this build）" }, "claimed"],
    ["a denial with a space the walk must see through", { code: 200, message: "签到成功，限流（未 触发）" }, "claimed"],
    // The English verbs are read on the clause with its spacing kept, where a word boundary
    // exists: 「whitelist」 is not 「hit」, and a negator five characters away excuses
    // 「triggered」 (2026-12-28 re-review: the two alphabets shared one space-free pass, so an
    // unrelated Latin word fired and 「rate is not yet triggered」 did not)
    ["a Latin word that only holds a firing verb", { code: 200, message: "签到成功，限流（未触发）whitelist cleared" }, "claimed"],
    ["a Latin word that only holds a firing verb, joined", { code: 200, message: "签到成功，限流（未触发）firewall on" }, "claimed"],
    ["an English negation inside the window", { code: 200, message: "签到成功，限流 rate is not yet triggered" }, "claimed"],
    ["an English negation the window cannot reach", { code: 200, message: "签到成功，限流 rate is not in effect but triggered" }, "failed"],
    ["an English assertion after a Chinese denial", { code: 200, message: "签到成功，限流（未触发）but in effect" }, "failed"],
    // the excuse filler stops at every clause edge, not only the ASCII ones, and the English
    // boundary is a letter boundary so a field name still reads (2026-12-29 re-review)
    ["an assertion after a full-width stop", { code: 200, message: "签到成功，限流 rate is not in effect。triggered" }, "failed"],
    ["an assertion after a full-width comma", { code: 200, message: "签到成功，限流 rate is not in effect，triggered" }, "failed"],
    ["an assertion in an identifier", { code: 200, message: "签到成功，限流（未触发）rate_limit_triggered" }, "failed"],
    ["an assertion in a past-participle field", { code: 200, message: "签到成功，限流（未触发）auto_blocked" }, "failed"],
    ["an assertion in a prefixed field", { code: 200, message: "签到成功，限流（未触发）already_fired" }, "failed"],
    // the Han twin of the field name above: the two roads agree that the word fired, whichever
    // alphabet it is written in (2026-12-29 re-review)
    ["the same assertion in Han", { code: 200, message: "签到成功，限流（未触发）命中" }, "failed"],
    ["an assertion in an inflected form", { code: 200, message: "签到成功，限流（未触发）hitting the limit" }, "failed"],
    ["an inflected form the first cut missed", { code: 200, message: "签到成功，限流（未触发）applying to you" }, "failed"],
    // The excuse slice and the filler inside it, pinned from both sides (2026-12-29 re-review:
    // narrowing either changed no row, which is how a documented width hides an untested one)
    ["a negator inside the slice", { code: 200, message: "签到成功，限流 has not yet been triggered" }, "claimed"],
    ["a negator the sentence names", { code: 200, message: "签到成功，限流 is not currently in effect" }, "claimed"],
    // one breach list for both roads: the compound road had read 突破/耗尽/超限 as assertions since
    // 2026-12-25, the later-assertion road had not, so a lift in front turned the same verb from a
    // refusal into a landed day (2026-12-29 review)
    ["a breach behind a lift", { code: 200, message: "签到成功，限流已解除，阈值被突破" }, "failed"],
    ["an exhausted quota behind a lift", { code: 200, message: "签到成功，限流已解除，配额已耗尽" }, "failed"],
    ["the breach the clause denies", { code: 200, message: "签到成功，限流已解除，配额未耗尽" }, "claimed"],
    ["a breach count, not a breach", { code: 200, message: "签到成功，限流已解除，突破次数已回落" }, "claimed"],
    ["an English breach behind a lift", { code: 200, message: "签到成功，限流已解除，the rule tripped" }, "failed"],
    ["the English breach the sentence denies", { code: 200, message: "签到成功，限流已解除，the limit was not reached" }, "claimed"],
    // a scope word borrows the negation and asserts the verb; the reach is one clause with a word
    // bound, not a character count, so a long adverb excuses and a far verb does not (2026-12-29
    // review: the character bound made the length of an adverb decide the answer)
    ["a scope word in front of the verb", { code: 200, message: "签到成功，限流已解除，not only hit" }, "failed"],
    ["a long adverb still excuses", { code: 200, message: "签到成功，限流已解除，not simultaneously hit" }, "claimed"],
    ["the negator too far from the verb", { code: 200, message: "签到成功，限流 is not enabled by default for most tenants and this tenant hit" }, "failed"],
    // every dash width ends the reach, not the em dash alone (2026-12-29 review)
    ["an en dash ends the reach", { code: 200, message: "签到成功，限流已解除，not – hit" }, "failed"],
    ["a hyphen ends the reach", { code: 200, message: "签到成功，限流已解除，not - hit" }, "failed"],
    // the same fix on the head window, which had only the ASCII marks: a negator in one clause may
    // not silence the next clause's condition, whichever width the mark is (2026-12-29 review)
    ["a negator across a full-width stop", { code: 200, message: "签到成功，限流 is not。系统繁忙" }, "failed"],
    ["a negator across a full-width colon", { code: 200, message: "签到成功，限流 is not：系统繁忙" }, "failed"],
    ["a negator across a bracket", { code: 200, message: "签到成功，限流 is not（系统繁忙）" }, "failed"],
    // the noun-head veto in the other alphabet: a ratio or a counter is a measure the way 命中率 is,
    // and the bare count with no noun is the shape still left over (2026-12-29 review)
    ["an English measure noun", { code: 200, message: "签到成功，限流正常，hit ratio 已回落" }, "claimed"],
    ["an English count", { code: 200, message: "签到成功，限流正常，trigger count is 0" }, "claimed"],
    ["an English counter", { code: 200, message: "签到成功，限流正常，the hit counter reset" }, "claimed"],
    ["a bare count with no noun", { code: 200, message: "签到成功，限流正常，hits 0" }, "failed"],
    // the conjunction in the join is a veto word like but: one word decided the day
    // (2026-12-29 review — 「…and triggered」 landed where 「…but triggered」 refused)
    ["a joined clause behind the negation", { code: 200, message: "签到成功，rate limit is not in effect and triggered" }, "failed"],
    ["a so-joined thought in front of the word", { code: 200, message: "签到成功，no timeout so rate limit hit" }, "failed"],
    // the head window's bound is two words: a denial right before the word excuses it, the negator
    // of an earlier thought does not reach across three (2026-12-29 review)
    ["a denial right before the word", { code: 200, message: "签到成功，no rate limit applied" }, "claimed"],
    ["a temporal clause in front of the word", { code: 200, message: "签到成功，not long after the rate limit hit" }, "failed"],
    ["the negator of another thought", { code: 200, message: "签到成功，without a token the rate limit hit" }, "failed"],
    // a breach verb has to name this account's machinery, or somebody else's number reads as this
    // account's breach (2026-12-29 review)
    ["a breach of somebody else's number", { code: 200, message: "签到成功，限流已解除，汇率超标" }, "claimed"],
    ["another bill exceeding its budget", { code: 200, message: "签到成功，限流已解除，今日费用超出预算" }, "claimed"],
    // the demotion guard is one guard on both roads now, and 可控/正常/良好 stop being demotions
    // when a range follows: 「超出可控范围」 and 「超出正常范围」 say the bound was crossed, which is
    // the breach itself (2026-12-29 review — the previous round had pinned this as a measure; the
    // re-review read both spellings as refusals, and the assertion road now agrees with the
    // compound road at 超标, not at 范围)
    ["a range the threshold crossed", { code: 200, message: "签到成功，限流已解除，阈值超出可控范围" }, "failed"],
    ["the same breach without a lift", { code: 200, message: "签到成功，限流阈值超出正常范围" }, "failed"],
    ["the measure the guard still reads", { code: 200, message: "签到成功，限流已解除，错误率 100% 可控" }, "claimed"],
    // a breach clause with no subject of its own speaks of the lifted limit; a clause that names
    // its own subject is somebody else's number (2026-12-29 review)
    ["a breach that refers back", { code: 200, message: "签到成功，限流已解除，然后超出了" }, "failed"],
    ["a breach that refers back once more", { code: 200, message: "签到成功，限流已解除，又被击穿" }, "failed"],
    ["a breach with no subject at all", { code: 200, message: "签到成功，限流已解除，超出阈值" }, "failed"],
    ["the same referral in English", { code: 200, message: "签到成功，Rate limit lifted, exceeded again" }, "failed"],
    // rate limiting is a state word like rate limit: one -ing decided the day (2026-12-29 review)
    ["a state word the list had no -ing for", { code: 200, message: "签到成功，Triggered rate limiting outside the normal range" }, "failed"],
    // a disclaimer scoped to somebody else implies this account is still in it; the same words
    // about this account are the denial itself (2026-12-29 review)
    ["a disclaimer scoped to other users", { code: 200, message: "签到成功，限流 is not in effect for other users" }, "failed"],
    ["a disclaimer scoped to this account", { code: 200, message: "签到成功，限流 is not in effect for this account" }, "claimed"],
    // two negators in one clause cancel each other (2026-12-29 review)
    ["a denial that is itself denied", { code: 200, message: "签到成功，It is not true that the rate limit was not hit" }, "failed"],
    // the same cancel test on the excuse side, with no disclaimer arm to answer for it: only the
    // negation count stands between 「not true that … was not hit」 and a settled day
    // (2026-12-31 review)
    ["a denial the excuse arm cancels", { code: 200, message: "签到成功，限流已解除，it is not true that the limit was not hit" }, "failed"],
    // a degree word borrows the negation: not always is not never (2026-12-29 review)
    ["a degree word in front of the verb", { code: 200, message: "签到成功，The rate limit is not always in effect" }, "failed"],
    // nor continues the denial it follows (2026-12-29 review)
    ["nor continues the denial", { code: 200, message: "签到成功，The rate limit was not hit, nor was the quota exceeded" }, "claimed"],
    // the documented misfire of the or veto: a denial spread over both conjuncts still refuses.
    // cheap side, pinned so a change has to face it (2026-12-29 review)
    ["the or veto's distributed denial", { code: 200, message: "签到成功，No timeout or rate limit was hit today" }, "failed"],
    // a neither pair about something else is not a denial of this condition (2026-12-29 review)
    ["a neither pair about something else", { code: 200, message: "签到成功，限流（neither tested nor verified）" }, "failed"],
    // the machinery may stand on either side of the breach verb, and it is the same noun list the
    // lift roads use: 配额/用量 were in one and not the other, so 「请求超出配额」 read as somebody
    // else's number while the bracket twin refused (2026-12-31 review)
    // read over the whole clause: the quota/noun may stand after the verb, and 阈值 is chosen here
    // so the row tests the window rather than the state list (2026-12-31 review)
    ["the machinery named after the verb", { code: 200, message: "签到成功，限流已解除，请求超出阈值" }, "failed"],
    ["an amount in the same clause", { code: 200, message: "签到成功，限流已解除，请求额度超出" }, "failed"],
    // the quota words the English half of the state tier has always had (`quota`), in the Han half
    // too — bare, so no other list can be answering for the row
    ["a quota the sentence states", { code: 200, message: "签到成功，配额不足" }, "failed"],
    // and a machinery word has to be a word: an unanchored `rate` matched 「generated」 and read the
    // generated file's own overshoot as this account's breach (2026-12-31 review)
    ["a machinery word has to be a word", { code: 200, message: "签到成功，限流已解除，the generated file exceeded spec" }, "claimed"],
    // a disclaimer scoped to another subject by any preposition, not only `for`
    ["a disclaimer scoped by another preposition", { code: 200, message: "签到成功，限流 is not in effect on other accounts" }, "failed"],
    // the bracket carries the same guard as the clause: one site with the rule and one without is
    // how this file's roads drifted apart before (2026-12-31 review)
    ["the same scope in the bracket", { code: 200, message: "签到成功，限流（is not in effect on other accounts）" }, "failed"],
    ["a disclaimer scoped to a place", { code: 200, message: "签到成功，限流 is not in effect in the other region" }, "failed"],
    ["the same account keeps the denial", { code: 200, message: "签到成功，限流 is not in effect for this account" }, "claimed"],
    // the cancel count is a clause: one negator per clause is not a double negation
    // (2026-12-31 review — the tail was counted whole, so a reassurance two commas away cancelled
    // the denial that came before it)
    ["two clauses, one negator each", { code: 200, message: "签到成功，rate limit is not triggered, no data lost" }, "claimed"],
    // a range named *inside* a containment verb is the measure again: 「100% 在可控范围内」 is the
    // same statement as 「100% 可控」, and only the spelling differed (2026-12-31 review)
    ["a range named inside a containment", { code: 200, message: "签到成功，错误率 100% 在可控范围内" }, "claimed"],
    // the quota words matched with an adverb between the noun and the state, because that is how
    // the answer is written: 「配额已耗尽」 landed while 「配额耗尽」 refused, and `quota exceeded`
    // refused while `quotas exceeded` landed (2026-12-31 review)
    ["a quota with an adverb between", { code: 200, message: "签到成功，配额已耗尽" }, "failed"],
    ["a usage counted today", { code: 200, message: "签到成功，今日用量超出" }, "failed"],
    ["the breach written before the quota", { code: 200, message: "签到成功，超出配额" }, "failed"],
    ["a plural quota", { code: 200, message: "签到成功，限流已解除，quotas exceeded" }, "failed"],
    // the traffic the limit exists to stop is this account's machinery (LIMIT_NOUNS had the word,
    // the breach gate did not)
    ["the traffic this limit stops", { code: 200, message: "签到成功，限流已解除，请求超出" }, "failed"],
    // the look behind the state word, so the order of two clauses cannot decide the day
    ["an assertion written before the lift", { code: 200, message: "签到成功，阈值已触发，限流已解除" }, "failed"],
    // a containment can be named from outside it, or denied inside it; both are the breach, and
    // only 「超出 + 范围」 used to read as one (2026-12-31 review)
    ["a containment named outside", { code: 200, message: "签到成功，限流已解除，用量在可控范围外" }, "failed"],
    ["a containment denied", { code: 200, message: "签到成功，限流已解除，用量不在可控范围内" }, "failed"],
    ["a containment kept inside", { code: 200, message: "签到成功，限流已解除，用量在可控范围内" }, "claimed"],
    ["a lead verb inside the range", { code: 200, message: "签到成功，错误率 100% 处于可控范围内" }, "claimed"],
    ["the bare word beside a containment", { code: 200, message: "签到成功，限流在可控范围内" }, "failed"],
    ["the bare word beside a crossed range", { code: 200, message: "签到成功，限流超出可控范围" }, "failed"],
    ["a range left outside, with a lead verb", { code: 200, message: "签到成功，限流处于正常范围之外" }, "failed"],
    // machinery in the object does not make somebody else's number this account's breach
    ["a foreign subject with a machinery object", { code: 200, message: "签到成功，限流已解除，汇率超出预期阈值" }, "claimed"],
    // the scope rule reads the clause, whichever preposition carries it and whichever side of the
    // word the negator stands on (2026-12-31 review)
    ["scoped by against", { code: 200, message: "签到成功，限流 is not enforced against other users" }, "failed"],
    ["scoped by among", { code: 200, message: "签到成功，the restriction is not in effect among other services" }, "failed"],
    ["scoped by to, in front of the word", { code: 200, message: "签到成功，no such restriction applies to other tenants" }, "failed"],
    // the head count is bounded by its clause: an earlier clause's 「no」 is not this clause's
    // second negator, so the denial still excuses the word (2026-12-31 review)
    ["the head count bounded by its clause", { code: 200, message: "签到成功，没有报错，限流 has not been triggered" }, "claimed"],
    // the new English nouns of the same condition
    ["a cap that was exceeded", { code: 200, message: "签到成功，cap exceeded today" }, "failed"],
    // and the gap they still leave: a bare `limit` is not a state word, so a sentence naming only
    // 「this limit」 is read as no condition at all. Pinned as measured, not as correct
    // (2026-12-31 review)
    ["a bare limit names no condition", { code: 200, message: "签到成功，This limit is not enforced against other users" }, "claimed"],
    // the scope rule also reads the segment between the negator and the verb: 「for other users it
    // is not hit」 denies the hit for the others, which leaves this account hit, while the same
    // sentence about 「this user」 is the plain denial (2026-12-31 review)
    ["the scope read between negator and verb", { code: 200, message: "签到成功，限流已解除，for other users it is not hit" }, "failed"],
    ["the same sentence about this account", { code: 200, message: "签到成功，限流已解除，for this user it is not hit" }, "claimed"],
    // the backward look must not eat a noun head: AGENTS.md has called 「触发器状态正常」 an aside
    // since 2026-12-26, and the compound road has had 器 in its list all along (2026-12-31 review)
    ["a trigger noun before the lift", { code: 200, message: "签到成功，限流阈值触发器状态正常，限流已解除" }, "claimed"],
    ["a trigger taken offline before the lift", { code: 200, message: "签到成功，触发器已下线，限流已解除" }, "claimed"],
    ["a trigger noun after the lift", { code: 200, message: "签到成功，限流已解除，限流阈值触发器状态正常" }, "claimed"],
    // an assertion with no subject of its own, written *ahead* of the lift: only the backward look
    // can see it, so the row names the look rather than the mirror order
    ["an assertion with no subject, ahead of the lift", { code: 200, message: "签到成功，已触发阈值，限流已解除" }, "failed"],
    // the scope that names everyone but this account is not a disclaimer of this account, while a
    // sentence that only says 「for anyone」 is still the plain denial (2026-12-31 review)
    ["everyone else but this account", { code: 200, message: "签到成功，rate limit is not in effect for anyone else, only this account" }, "failed"],
    ["for anyone is still the denial", { code: 200, message: "签到成功，限流 is not in effect for anyone" }, "claimed"],
    // the noun set, member by member: an unbounded scope is not an excuse either way
    ["scoped to everybody", { code: 200, message: "签到成功，限流 is not in effect for everyone" }, "failed"],
    ["scoped to all users", { code: 200, message: "签到成功，限流 is not in effect for all users" }, "failed"],
    ["scoped to none of them", { code: 200, message: "签到成功，限流 is not in effect for none of them" }, "failed"],
    // an ideographic comma cuts the adverb gap like every other comma: the notice about two alerts
    // is not this account\u2019s quota (2026-12-31 review)
    ["a class list split by an ideographic comma", { code: 200, message: "签到成功，配额、内存不足的告警已恢复" }, "claimed"],
    ["a balance that ran out", { code: 200, message: "签到成功，限流已解除，余额已耗尽" }, "failed"],
    // cap is only a condition when something is said about it: the policy sentence states a number,
    // the breach phrase crosses it (2026-12-31 review)
    ["a cap stated as a policy", { code: 200, message: "签到成功，the cap is 100 requests" }, "claimed"],
    ["a cap written in Han beside the noun", { code: 200, message: "签到成功，限流已解除，cap 已超出" }, "failed"],
    // the Latin half of FOREIGN_SUBJECT shipped as two backspace characters and matched nothing; the
    // row is what would have caught it (2026-12-31 review)
    ["a budget named in English", { code: 200, message: "签到成功，限流已解除，the budget exceeded its threshold" }, "claimed"],
    ["a bandwidth meter is not this account", { code: 200, message: "签到成功，限流已解除，带宽超出阈值" }, "claimed"],
    // each lead verb of the outside-range spelling gets its own row, because a list with no row for
    // a member is a list anyone can shorten
    ["a range left outside by 位于", { code: 200, message: "签到成功，限流已解除，用量位于可控范围外" }, "failed"],
    ["a range left outside by 落入", { code: 200, message: "签到成功，限流已解除，用量落入可控范围外" }, "failed"],
    // a contraction reaches the same arms its spelled-out twin does (2026-12-29 review)
    ["a contraction in the bracket", { code: 200, message: "签到成功，限流（isn't in effect）" }, "claimed"],
    ["a contraction on the clause road", { code: 200, message: "签到成功，限流 isn't in effect" }, "claimed"],
    // 「not so much as hit」 is the negator's own idiom, and neither…nor is a denial in one word
    ["the idiom the negator owns", { code: 200, message: "签到成功，rate limit not so much as hit" }, "claimed"],
    ["a neither denial", { code: 200, message: "签到成功，rate limit neither hit nor exceeded" }, "claimed"],
    ["the same denial in the bracket", { code: 200, message: "签到成功，限流（neither hit nor exceeded）" }, "claimed"],
    // four members of the negator list had no sentence of their own: the sweep deleted each
    // and nothing anywhere answered differently (2026-12-31 sweep). These are the four, in the
    // shape the list is written for — a negator standing where the verb would stand.
    ["a never denial", { code: 200, message: "签到成功，never hit the rate limit today" }, "claimed"],
    ["a without denial", { code: 200, message: "签到成功，the request passed without hitting a cap" }, "claimed"],
    ["an unable denial", { code: 200, message: "签到成功，unable to hit the rate limit" }, "claimed"],
    ["a cannot denial", { code: 200, message: "签到成功，cannot exceed the quota today" }, "claimed"],
    // the shape the measure veto leaves: an English verb whose object is a Han word has no English
    // noun to read (2026-12-29 review)
    ["an English verb before a Han word", { code: 200, message: "签到成功，限流正常，applying 该补丁后恢复" }, "failed"],
    // four words of denial still excuse the verb: the reach's near side, pinned (2026-12-29 review;
    // its far side is a documented unknown — every five-word sentence we could write is a denial,
    // and a row that pins a wrong refusal would pin a mistake)
    ["a four-word reach still excuses", { code: 200, message: "签到成功，限流 is not a rule this gateway hit" }, "claimed"],
    // measured gaps, pinned so a change has to face them (2026-12-29 review)
    ["a negator after the verb", { code: 200, message: "签到成功，rate limit hit? no" }, "failed"],
    ["a hyphenated denial", { code: 200, message: "签到成功，rate limit no-hit day" }, "failed"],
    // the machinery gate reads the English breach verbs too: without BREACH_EN in the gate
    // 「限流已解除，the fuse exceeded its rating」 refused while 「限流已解除，汇率超标」 landed —
    // the gate's Han half did not reach the alphabet the verbs were added in (2026-12-29 review;
    // this is also the eighteenth row, which is what the previous commit message said there were)
    ["a breach in somebody else's parts", { code: 200, message: "签到成功，限流已解除，the fuse exceeded its rating" }, "claimed"],
    ["a degree with no count, bracketed", { code: 200, message: "签到成功，频繁（已解除）" }, "failed"],
    // a space is not an edge in the lift head; a newline still is (2026-12-28 re-review)
    ["a window across a newline", { code: 200, message: "签到成功，限流冷却\n已过" }, "failed"],
    ["a window across a newline, bracketed", { code: 200, message: "签到成功，限流（冷却\n已过）" }, "failed"],
    // a lifting bracket cancels the condition it is attached to, not every word in the
    // sentence, and a bare 到/过 says nothing without the window it names
    // (2026-12-28 re-review)
    ["another condition's window", { code: 200, message: "签到成功，系统繁忙（冷却时间已过）" }, "failed"],
    ["another condition's window, in the clause", { code: 200, message: "签到成功，系统繁忙冷却已过" }, "failed"],
    ["an expiry that does not end its clause", { code: 200, message: "签到成功，限流冷却已过未解除" }, "failed"],
    ["another condition's list", { code: 200, message: "签到成功，错误（名单已全部清理）" }, "failed"],
    ["an expiry with nothing to expiry", { code: 200, message: "签到成功，超时（已到）" }, "failed"],
    ["a degree with nothing behind it", { code: 200, message: "签到成功，频繁（均已解除）" }, "failed"],
    ["expired, unnamed", { code: 200, message: "签到成功，限流（已过期）" }, "failed"],
    // the passive belongs to the lift verb, not to the noun: a prefix long enough to have
    // swallowed 被 (the old rule) is no longer available here (2026-12-28 re-review)
    ["a passive past the head", { code: 200, message: "签到成功，限流（风控黑名单策略状态被解除）" }, "claimed"],
    // the inner state word's lift arm reaches as far as the bracket's own head does
    ["a lift five characters from the inner noun", { code: 200, message: "签到成功，限流（风控黑名单策略正常）" }, "claimed"],
    // a class modifier stays a class when the day's own word stands between it and the noun
    ["a class word before the day", { code: 200, message: "别人账号今天还没有签到" }, "claimed"],
    // the verb half of that guard, and the filler a sentence puts between the class and its
    // noun (2026-12-28 re-review: the window was dropped, so these read as this account)
    ["a registered account before the day", { code: 200, message: "注册账号今天还没有签到" }, "claimed"],
    ["a class word with a filler", { code: 200, message: "别人的账号还没有签到" }, "claimed"],
    ["a claimed account with a filler", { code: 200, message: "已领取的账号还没有签到" }, "claimed"],
    ["every user, with a counter", { code: 200, message: "各位用户还没有签到" }, "claimed"],
    ["a newcomer's own day", { code: 200, message: "新来的你今天还没有签到" }, "claimed"],
    // an adjunct before the day word is not a class modifier: 登录后今天… states this day open
    ["an adjunct before today", { code: 200, message: "登录后今天还没有签到" }, "failed"],
    ["an event before today", { code: 200, message: "签到活动今天还没有签到" }, "failed"],
    ["a trial before today", { code: 200, message: "免费试用今天还没有签到" }, "failed"],
    ["a class word before today", { code: 200, message: "新用户今天还没有签到" }, "claimed"],
    ["need-not, not a negated lift", { code: 200, message: "签到成功，不用解除限流" }, "claimed"],
    ["never mind the need", { code: 200, message: "签到成功，不必关闭限流" }, "claimed"],
    ["not necessarily a lift", { code: 200, message: "签到成功，未必需解除限流" }, "failed"],
    ["a negator further than the old class", { code: 200, message: "签到成功，限流还没有完全解除" }, "failed"],
    ["a lift negated with a qualifier", { code: 200, message: "签到成功，限流未完全恢复正常" }, "failed"],
    // 「无需」 says the lift is not needed, not that it did not happen (2026-12-27 re-review)
    ["no need to lift", { code: 200, message: "签到成功，无需解除限流" }, "claimed"],
    ["a modal with a particle", { code: 200, message: "签到成功，限流已解除，都会被触发" }, "claimed"],
    ["a modal, then a passive", { code: 200, message: "签到成功，限流已解除，会被触发" }, "claimed"],
    ["mostly normal", { code: 200, message: "签到成功，限流（基本正常）" }, "claimed"],
    ["roughly controllable", { code: 200, message: "签到成功，限流（大致可控）" }, "claimed"],
    ["largely lifted", { code: 200, message: "签到成功，限流（已大致解除）" }, "claimed"],
    ["a state said to be fair", { code: 200, message: "签到成功，限流状态尚可" }, "claimed"],
    // the class words the list still had to learn
    ["some users", { code: 200, message: "一些用户还没有签到" }, "claimed"],
    ["users who have", { code: 200, message: "有的用户还没有签到" }, "claimed"],
    ["any single user", { code: 200, message: "任何一位用户还没有签到" }, "claimed"],
    ["every single user", { code: 200, message: "每一位用户还没有签到" }, "claimed"],
    ["a few users", { code: 200, message: "个别用户还没有签到" }, "claimed"],
    ["the remaining users", { code: 200, message: "其余用户还没有签到" }, "claimed"],
    ["a number of users", { code: 200, message: "若干用户还没有签到" }, "claimed"],
    ["someone else's account", { code: 200, message: "他人账号还没有签到" }, "claimed"],
    ["another person's account", { code: 200, message: "别人账号还没有签到" }, "claimed"],
    ["certain accounts", { code: 200, message: "某些账号还没有签到" }, "claimed"],
    ["no error happened", { code: 200, message: "签到成功，频繁（未发生错误）" }, "claimed"],
    ["a numbered clause that denies", { code: 200, message: "限流1.未触发" }, "claimed"],
    ["the threshold in a numbered clause", { code: 200, message: "限流阈值1.未触发" }, "claimed"],
    // a class word that is not the bare quantifier
    ["every user, bare", { code: 200, message: "每用户还没有签到" }, "claimed"],
    ["all users, bare", { code: 200, message: "全用户还没签到" }, "claimed"],
    ["each user, bare", { code: 200, message: "各用户还没有签到" }, "claimed"],
    ["all kinds of users", { code: 200, message: "各种用户还没签到" }, "claimed"],
    ["any user", { code: 200, message: "任一用户尚未领取" }, "claimed"],
    ["any account", { code: 200, message: "任意账号还未签到" }, "claimed"],
    ["no user", { code: 200, message: "任何用户都没签到" }, "claimed"],
    ["the membership account is this one", { code: 200, message: "会员账号还没有签到" }, "failed"],
    ["the membership account again", { code: 200, message: "会员账户还没有签到" }, "failed"],
    // the ASCII stop is an edge in the negation walk too: the same sentence read one way
    // with the full-width stop and another with the half-width one (2026-12-27 re-review)
    ["a decimal under a bare negator", { code: 200, message: "签到成功，未触发.5限流" }, "claimed"],
    ["an adjusted timeout", { code: 200, message: "签到成功，超时时间已调整，不可忽略" }, "claimed"],
    ["a threshold raised, parts ignored", { code: 200, message: "签到成功，限流阈值已提升，超出部分忽略" }, "claimed"],
    ["a lifted list", { code: 200, message: "风控名单已更新，本次命中，签到成功" }, "claimed"],
    // the same disclaimer with no 已, and with a count between the verb and the word:
    // 「限流解除了」, 「维护结束」, 「已解除 100 条限流」 read as refusals while 「已解除限流」 and
    // 「已处理 3 个错误」 were understood (2026-12-26 review)
    ["lifted, with 了 only", { code: 200, message: "签到成功，限流解除了" }, "claimed"],
    ["cancelled, no 已", { code: 200, message: "签到成功，限流取消" }, "claimed"],
    ["maintenance that ended", { code: 200, message: "签到成功，维护结束" }, "claimed"],
    ["a lifted count", { code: 200, message: "签到成功，已解除 100 条限流" }, "claimed"],
    ["no longer counted", { code: 200, message: "签到成功，超时不再计入" }, "claimed"],
    ["an unrelated error", { code: 200, message: "签到成功，其他系统错误与此无关" }, "claimed"],
    ["a cleaned record", { code: 200, message: "签到成功，发送记录中的异常已清理" }, "claimed"],
    // the machinery nouns, one row each: a list whose members have no rows can be shortened in
    // silence, and the plural was the half that had none (2026-12-31 review). The leading clause
    // names no machinery of its own, so only the noun in the tail answers
    ["the plural thresholds", { code: 200, message: "系统繁忙已恢复，the thresholds were exceeded" }, "failed"],
    ["the plural limits", { code: 200, message: "系统繁忙已恢复，the daily limits were reached" }, "failed"],
    ["the plural rates", { code: 200, message: "系统繁忙已恢复，the rates exceeded their ceiling" }, "failed"],
    ["the plural rules", { code: 200, message: "系统繁忙已恢复，the rules were tripped" }, "failed"],
    ["the plural windows", { code: 200, message: "系统繁忙已恢复，the windows exceeded their bound" }, "failed"],
    ["the plural counters", { code: 200, message: "系统繁忙已恢复，the counters exceeded their bound" }, "failed"],
    ["the plural lists", { code: 200, message: "系统繁忙已恢复，the lists were tripped" }, "failed"],
    ["the noun 配额", { code: 200, message: "系统繁忙已恢复，the 配额 was exceeded" }, "failed"],
    ["the noun 用量", { code: 200, message: "系统繁忙已恢复，用量 was exceeded" }, "failed"],
    ["the noun 接口", { code: 200, message: "系统繁忙已恢复，the 接口 exceeded its bound" }, "failed"],
    ["the noun 调用", { code: 200, message: "系统繁忙已恢复，the 调用 exceeded its bound" }, "failed"],
    ["the noun 请求", { code: 200, message: "系统繁忙已恢复，the 请求 exceeded its bound" }, "failed"],
    ["the noun 访问", { code: 200, message: "系统繁忙已恢复，the 访问 exceeded its bound" }, "failed"],
    ["the noun 冷却", { code: 200, message: "系统繁忙已恢复，the 冷却 exceeded its bound" }, "failed"],
    // the quota nouns and the state tails, each one on its own: 「额度已经用尽」 is the same sentence as
    // 「配额已耗尽」 with two different members of the two lists (2026-12-31 review)
    ["the noun 额度 with a tail", { code: 200, message: "限流已解除，额度已经用尽" }, "failed"],
    ["the noun 上限 with a tail", { code: 200, message: "限流已解除，上限已满" }, "failed"],
    ["the noun 金额 with a tail", { code: 200, message: "限流已解除，金额超限" }, "failed"],
    ["the noun 点数 with a tail", { code: 200, message: "限流已解除，点数不足" }, "failed"],
    ["the tail 用尽", { code: 200, message: "限流已解除，配额用尽" }, "failed"],
    ["the tail 已满", { code: 200, message: "限流已解除，额度已满" }, "failed"],
    ["the tail 超限", { code: 200, message: "限流已解除，配额超限" }, "failed"],
    ["the tail 不足 with a space", { code: 200, message: "限流已解除，配额 不足" }, "failed"],
    ["the tail 不足 with a full-width space", { code: 200, message: "限流已解除，配额　不足" }, "failed"],
    ["a long adverb inside the quota gap", { code: 200, message: "限流已解除，配额到今天已经全部耗尽" }, "failed"],
    ["the quota stated ahead of the verb", { code: 200, message: "限流已解除，超出限额" }, "failed"],
    // the cap in its other order, and a word or two between the verb and the noun: the arm that
    // reads 「exceeded the cap」 had no row at all, so reversing the phrase was the same as not
    // writing it (2026-12-31 review)
    ["the cap exceeded, verb first", { code: 200, message: "限流已解除，the cap was exceeded" }, "failed"],
    ["the cap crossed", { code: 200, message: "限流已解除，exceeded the cap" }, "failed"],
    ["the restrictions crossed", { code: 200, message: "限流已解除，exceeded the restrictions" }, "failed"],
    ["the limits hit", { code: 200, message: "限流已解除，hit the limits" }, "failed"],
    ["the cap tripped two words off", { code: 200, message: "限流已解除，we reached the daily cap" }, "failed"],
    ["a cap the sentence denies", { code: 200, message: "限流已解除，the cap is not exceeded" }, "claimed"],
    ["a cap denied in Han", { code: 200, message: "限流已解除，配额未被超出" }, "claimed"],
    // the negator a verb cannot see, spelled with the cap: reading past the verb is what
    // 「hit, not the counter」 makes dangerous, so 「hit no cap」 stays a refusal (2026-12-31 review)
    ["the negator behind the verb", { code: 200, message: "限流已解除，hit no cap" }, "failed"],
    // every meter that is somebody else's number, one row each: the list had two rows and eleven
    // members (2026-12-31 review)
    ["费用 is not this account", { code: 200, message: "限流已解除，费用超标" }, "claimed"],
    ["价格 is not this account", { code: 200, message: "限流已解除，价格超标" }, "claimed"],
    ["成本 is not this account", { code: 200, message: "限流已解除，成本超标" }, "claimed"],
    ["评分 is not this account", { code: 200, message: "限流已解除，评分超标" }, "claimed"],
    ["预算 is not this account", { code: 200, message: "限流已解除，预算超标" }, "claimed"],
    ["房价 is not this account", { code: 200, message: "限流已解除，房价超标" }, "claimed"],
    ["油价 is not this account", { code: 200, message: "限流已解除，油价超标" }, "claimed"],
    ["水位 is not this account", { code: 200, message: "限流已解除，水位超标" }, "claimed"],
    ["流量 is not this account", { code: 200, message: "限流已解除，流量超标" }, "claimed"],
    ["磁盘 is not this account", { code: 200, message: "限流已解除，磁盘超标" }, "claimed"],
    ["连接数 is not this account", { code: 200, message: "限流已解除，连接数超标" }, "claimed"],
    ["a rating in English", { code: 200, message: "限流已解除，the rating exceeded its level" }, "claimed"],
    ["a price in English", { code: 200, message: "限流已解除，the price exceeded its level" }, "claimed"],
    ["a cost in English", { code: 200, message: "限流已解除，the cost exceeded its level" }, "claimed"],
    ["an exchange in English", { code: 200, message: "限流已解除，the exchange exceeded its level" }, "claimed"],
    ["an invoice in English", { code: 200, message: "限流已解除，the invoice exceeded its level" }, "claimed"],
    // the scope nouns, one row each: the sentence denies that the limit applies to *them*, which
    // says this account is still under it (2026-12-31 review)
    ["scoped to another", { code: 200, message: "限流 is not in effect for another user" }, "failed"],
    ["scoped to others", { code: 200, message: "限流 is not in effect for others" }, "failed"],
    ["scoped to anybody else", { code: 200, message: "限流 is not in effect for anybody else" }, "failed"],
    ["scoped to free plans", { code: 200, message: "限流 is not in effect for free plans" }, "failed"],
    ["scoped to premium accounts", { code: 200, message: "限流 is not in effect for premium accounts" }, "failed"],
    ["scoped to new users", { code: 200, message: "限流 is not in effect for new users" }, "failed"],
    ["scoped to vip users", { code: 200, message: "限流 is not in effect for vip users" }, "failed"],
    ["scoped to nobody", { code: 200, message: "限流 is not in effect for nobody" }, "failed"],
    ["scoped to no one", { code: 200, message: "限流 is not in effect for no one" }, "failed"],
    ["scoped to everybody", { code: 200, message: "限流 is not in effect for everybody" }, "failed"],
    // the noun-head class, one row per character the class is supposed to read: a head is a word,
    // so each member needs its own noun (触发规则, 命中者, 命中报表). 头/段/位 stay aliases — no sentence this
    // loop could write exercises them, and deleting one changes no answer (2026-12-31 review)
    ["a 规 head", { code: 200, message: "限流已解除，触发规则已上线" }, "claimed"],
    ["a 则 head", { code: 200, message: "限流已解除，命中则报警" }, "claimed"],
    ["a 者 head", { code: 200, message: "限流已解除，命中者名单已公布" }, "claimed"],
    ["an 员 head", { code: 200, message: "限流已解除，超限员工已提醒" }, "claimed"],
    ["a 机 head", { code: 200, message: "限流已解除，触发机器已下线" }, "claimed"],
    ["a 名 head", { code: 200, message: "限流已解除，命中名单已更新" }, "claimed"],
    ["a 率 head", { code: 200, message: "限流已解除，命中率已回落" }, "claimed"],
    ["a 数 head", { code: 200, message: "限流已解除，命中数据已归档" }, "claimed"],
    ["a 表 head", { code: 200, message: "限流已解除，命中表已重置" }, "claimed"],
    ["a 单 head", { code: 200, message: "限流已解除，超限单已开出" }, "claimed"],
    ["a 段 head", { code: 200, message: "限流已解除，超限段已重置" }, "claimed"],
    ["a 位 head", { code: 200, message: "限流已解除，命中位图已清空" }, "claimed"],
    ["a 头 head", { code: 200, message: "限流已解除，触发头寸已平仓" }, "claimed"],
    // 人 is not in the class on purpose: 人数 after a verb is the count of hits, and the count
    // says the bound was crossed (2026-12-31 review)
    ["a 人数 is a measure, not a head", { code: 200, message: "限流已解除，命中人数已超标" }, "failed"],
    // the containment leads on both sides of a negation, and the same ceiling stated as a subject
    // rather than an object: 「流量超出上限」 is a sentence about the meter and lands, 「上限被流量超出」 is a
    // sentence about this account's ceiling and refuses — the subject decides, not the order
    // (2026-12-31 review, asked by a lane that read the pair as the order deciding the day)
    ["a 处于 lead outside", { code: 200, message: "限流已解除，用量处于可控范围外" }, "failed"],
    ["a denied 在 containment", { code: 200, message: "限流已解除，用量不在可控范围内" }, "failed"],
    ["a denied 位于 containment", { code: 200, message: "限流已解除，用量不位于可控范围内" }, "failed"],
    ["a denied 落入 containment", { code: 200, message: "限流已解除，用量不落入可控范围" }, "failed"],
    ["a denied 处于 containment", { code: 200, message: "限流已解除，用量不处于可控范围内" }, "failed"],
    ["a 未 negated containment", { code: 200, message: "限流已解除，用量未处于可控区间" }, "failed"],
    ["the meter as the subject", { code: 200, message: "限流已解除，流量超出上限" }, "claimed"],
    ["the ceiling as the subject of a 被", { code: 200, message: "限流已解除，上限被流量超出" }, "failed"],
    // the trigger noun in the lift head, in both roads: the veto learned 器 last round and the
    // bracket still could not name it, so one sentence answered two ways with and without a
    // bracket (2026-12-31 review)
    ["a trigger noun inside the bracket", { code: 200, message: "签到成功，限流（触发器状态正常）" }, "claimed"],
    ["a trigger noun in the clause", { code: 200, message: "签到成功，限流触发器状态正常" }, "claimed"],
    // the cap tails, each one named: the phrase list had three members and one row (2026-12-31
    // review) — and the negator in front of the tail is the same sentence denied
    ["the cap ran out", { code: 200, message: "签到成功，限流已解除，the cap 已耗尽" }, "failed"],
    ["the cap is full", { code: 200, message: "签到成功，限流已解除，the cap 已满" }, "failed"],
    ["the cap tripped", { code: 200, message: "签到成功，限流已解除，the cap was tripped" }, "failed"],
    // the same two reaches, measured where nothing else in the sentence carries the noun: a gap
    // of seven characters and a space after 超出 are both the quota speaking (2026-12-31 review)
    ["a long gap before 不足", { code: 200, message: "签到成功，限流已解除，配额到今天已经全部不足" }, "failed"],
    ["the quota named after the verb, with a space", { code: 200, message: "签到成功，超出 配额" }, "failed"],
    ["the quota five characters past the verb", { code: 200, message: "签到成功，超出今天的全部配额" }, "failed"],
    // the cap phrases in a clause that names no limit of its own: with 限流 in front, the
    // anaphora carries the breach and the cap arm could be deleted in silence (2026-12-31 sweep)
    ["the cap crossed, no limit named", { code: 200, message: "签到成功，系统繁忙已恢复，exceeded the cap" }, "failed"],
    ["the restrictions crossed, no limit named", { code: 200, message: "签到成功，系统繁忙已恢复，exceeded the restrictions" }, "failed"],
    ["the limits hit, no limit named", { code: 200, message: "签到成功，系统繁忙已恢复，hit the limits" }, "failed"],
    ["the cap reached, no limit named", { code: 200, message: "签到成功，系统繁忙已恢复，reached the cap" }, "failed"],
    ["the cap exceeded behind its noun", { code: 200, message: "签到成功，系统繁忙已恢复，the cap was exceeded" }, "failed"],
    ["the cap 已满", { code: 200, message: "签到成功，系统繁忙已恢复，the cap 已满" }, "failed"],
    ["the cap tripped, no limit named", { code: 200, message: "签到成功，系统繁忙已恢复，the cap tripped" }, "failed"],
    // the two cap tails that only the phrase itself carries, with no condition word beside them
    // (2026-12-31 review)
    ["the cap was reached", { code: 200, message: "签到成功，the cap was reached" }, "failed"],
    ["the cap was hit", { code: 200, message: "签到成功，the cap was hit" }, "failed"],
    // the one machinery noun no row carried: 限制/额度/上限/窗口/规则/策略/次数/名单 were each
    // deletable until this batch (2026-12-31 sweep)
    ["the noun 限制", { code: 200, message: "签到成功，系统繁忙已解决，限制被突破" }, "failed"],
    ["the noun 额度 as machinery", { code: 200, message: "签到成功，系统繁忙已解决，the 额度 was breached" }, "failed"],
    ["the noun 上限 as machinery", { code: 200, message: "签到成功，系统繁忙已解决，the 上限 was breached" }, "failed"],
    ["the noun 窗口 as machinery", { code: 200, message: "签到成功，系统繁忙已解决，窗口被击穿" }, "failed"],
    ["the noun 规则 as machinery", { code: 200, message: "签到成功，系统繁忙已解决，规则被击穿" }, "failed"],
    ["the noun 策略 as machinery", { code: 200, message: "签到成功，系统繁忙已解决，策略被击穿" }, "failed"],
    ["the noun 次数 as machinery", { code: 200, message: "签到成功，系统繁忙已解决，次数被击穿" }, "failed"],
    ["the noun 名单 as machinery", { code: 200, message: "签到成功，系统繁忙已解决，名单被击穿" }, "failed"],
    ["the noun policy in English", { code: 200, message: "签到成功，系统繁忙已恢复，the policy was breached" }, "failed"],
    // every foreign meter with a threshold as its object — the shape where the gate decides,
    // since 「费用超标」 lands on the anaphora alone and tests nothing (2026-12-31 sweep)
    ["费用 with a threshold object", { code: 200, message: "签到成功，限流已解除，费用超出预期阈值" }, "claimed"],
    ["价格 with a threshold object", { code: 200, message: "签到成功，限流已解除，价格超出预期阈值" }, "claimed"],
    ["成本 with a threshold object", { code: 200, message: "签到成功，限流已解除，成本超出预期阈值" }, "claimed"],
    ["评分 with a threshold object", { code: 200, message: "签到成功，限流已解除，评分超出预期阈值" }, "claimed"],
    ["预算 with a threshold object", { code: 200, message: "签到成功，限流已解除，预算超出预期阈值" }, "claimed"],
    ["房价 with a threshold object", { code: 200, message: "签到成功，限流已解除，房价超出预期阈值" }, "claimed"],
    ["油价 with a threshold object", { code: 200, message: "签到成功，限流已解除，油价超出预期阈值" }, "claimed"],
    ["水位 with a threshold object", { code: 200, message: "签到成功，限流已解除，水位超出预期阈值" }, "claimed"],
    ["磁盘 with a threshold object", { code: 200, message: "签到成功，限流已解除，磁盘超出预期阈值" }, "claimed"],
    ["连接数 with a threshold object", { code: 200, message: "签到成功，限流已解除，连接数超出预期阈值" }, "claimed"],
    ["a rating with a threshold object", { code: 200, message: "签到成功，限流已解除，the rating exceeded the threshold" }, "claimed"],
    ["a price with a threshold object", { code: 200, message: "签到成功，限流已解除，the price exceeded the threshold" }, "claimed"],
    ["a cost with a threshold object", { code: 200, message: "签到成功，限流已解除，the cost exceeded the threshold" }, "claimed"],
    ["a budget with a threshold object", { code: 200, message: "签到成功，限流已解除，the budget exceeded the threshold" }, "claimed"],
    ["an exchange with a threshold object", { code: 200, message: "签到成功，限流已解除，the exchange exceeded the threshold" }, "claimed"],
    ["an invoice with a threshold object", { code: 200, message: "签到成功，限流已解除，the invoice exceeded the threshold" }, "claimed"],
    // 额度 as a quota noun, decided by the noun and not by a standalone state word
    ["额度不足", { code: 200, message: "签到成功，限流已解除，额度不足" }, "failed"],
    // a quota that was *breached*, with no condition word in the sentence at all: 突破/击穿 had to
    // join the quota tails, or 「配额被击穿」 read as nothing (2026-12-31 review)
    ["a quota broken through", { code: 200, message: "签到成功，配额被击穿" }, "failed"],
    // the quota window stops at a time the sentence has not reached, which the
    // assertion road has always done and the window did not (2026-12-31 review):
    // the list is one marker per row, and no marker is implied by another — the
    // modal characters (会/将/要) carry the readings an adverb used to spell
    ["a day not reached", { code: 200, message: "签到成功，限流已解除，配额明天不足" }, "claimed"],
    ["明日 is the same day", { code: 200, message: "签到成功，限流已解除，配额明日不足" }, "claimed"],
    ["the day after tomorrow", { code: 200, message: "签到成功，限流已解除，配额后天不足" }, "claimed"],
    ["a week not reached", { code: 200, message: "签到成功，限流已解除，配额下周不足" }, "claimed"],
    ["a month not reached", { code: 200, message: "签到成功，限流已解除，配额下月不足" }, "claimed"],
    ["a year not reached", { code: 200, message: "签到成功，限流已解除，配额明年不足" }, "claimed"],
    // 将来 and 未来 are not members of the marker list: 将 and 未 already cut the gap, so
    // these two rows pin the character rule rather than a word (2026-12-31 sweep)
    ["将来 without the word in the list", { code: 200, message: "签到成功，限流已解除，配额将来不足" }, "claimed"],
    ["未来 without the word in the list", { code: 200, message: "签到成功，限流已解除，配额未来不足" }, "claimed"],
    ["from now on", { code: 200, message: "签到成功，限流已解除，配额今后不足" }, "claimed"],
    ["afterwards", { code: 200, message: "签到成功，限流已解除，配额以后不足" }, "claimed"],
    ["之后 names a later point", { code: 200, message: "签到成功，限流已解除，配额之后不足" }, "claimed"],
    ["the bare modal before the tail", { code: 200, message: "签到成功，限流已解除，配额会不足" }, "claimed"],
    ["将 before the tail", { code: 200, message: "签到成功，限流已解除，配额将不足" }, "claimed"],
    ["要 before the tail", { code: 200, message: "签到成功，限流已解除，配额要不足" }, "claimed"],
    // a forecast is not an assertion on either road that asks. The quota window learned the
    // time markers last round; the assertion look learned 后天/下周/下月/明年 this round, after a lane
    // read the row below and found it pinning the very over-refusal this loop had just said was
    // wrong (2026-12-31 review). Two denials of the same forecast, spelled with 尚未 and 还没,
    // came back the same day: the gap cut them before, and nothing said so in a row.
    ["a breach tail with a time word but no modal", { code: 200, message: "签到成功，限流已解除，配额下周才耗尽" }, "claimed"],
    ["a quota not yet exhausted", { code: 200, message: "签到成功，限流已解除，配额尚未耗尽" }, "claimed"],
    ["a quota 还没 exhausted", { code: 200, message: "签到成功，限流已解除，配额还没耗尽" }, "claimed"],
    // the asymmetry that is left, recorded as measured: the tense list is read where an
    // *assertion* is judged, not where the state word's own compound clause is read, so a
    // limit whose threshold fires next week still refuses
    ["a state word's own clause with a future", { code: 200, message: "签到成功，限流阈值下周触发" }, "failed"],
    // the cap phrase's verb-first arm does name its nouns: deleting `limits?` from it turns
    // these two red, which is the difference between a row and an alias (2026-12-31, by hand)
    ["the limits exceeded, said after the verb", { code: 200, message: "签到成功，exceeded the limits" }, "failed"],
    ["the limits hit today", { code: 200, message: "签到成功，we hit the limits today" }, "failed"],
    // A lane deleted 40 of this list's 42 modifiers and every row answered the same — and it
    // was right that the rows do not need them, and wrong to conclude the words do not decide
    // anything: the existing row 「所有用户还没有签到」 names no day, so the class gate is never
    // asked. With the day named, 「所有用户今天还没有签到」 turns on the word (proved by hand
    // 2026-12-31: delete 所有 and these two rows answer `failed`). One row per modifier, so the
    // sweep can no longer call an unexercised word a harmless one.
    ["class 新 before the day", { code: 200, message: "新用户今天还没有签到" }, "claimed"],
    ["class 老 before the day", { code: 200, message: "老用户今天还没有签到" }, "claimed"],
    ["class 各 before the day", { code: 200, message: "各用户今天还没有签到" }, "claimed"],
    ["class 每 before the day", { code: 200, message: "每用户今天还没有签到" }, "claimed"],
    ["class 全 before the day", { code: 200, message: "全用户今天还没有签到" }, "claimed"],
    ["class 任何 before the day", { code: 200, message: "任何用户今天还没有签到" }, "claimed"],
    ["class 任一 before the day", { code: 200, message: "任一用户今天还没有签到" }, "claimed"],
    ["class 任意 before the day", { code: 200, message: "任意用户今天还没有签到" }, "claimed"],
    ["class 一些 before the day", { code: 200, message: "一些用户今天还没有签到" }, "claimed"],
    ["class 有的 before the day", { code: 200, message: "有的用户今天还没有签到" }, "claimed"],
    ["class 个别 before the day", { code: 200, message: "个别用户今天还没有签到" }, "claimed"],
    ["class 其余 before the day", { code: 200, message: "其余用户今天还没有签到" }, "claimed"],
    ["class 若干 before the day", { code: 200, message: "若干用户今天还没有签到" }, "claimed"],
    ["class 他人 before the day", { code: 200, message: "他人用户今天还没有签到" }, "claimed"],
    ["class 别人 before the day", { code: 200, message: "别人用户今天还没有签到" }, "claimed"],
    ["class 某些 before the day", { code: 200, message: "某些用户今天还没有签到" }, "claimed"],
    ["class 其他 before the day", { code: 200, message: "其他用户今天还没有签到" }, "claimed"],
    ["class 别的 before the day", { code: 200, message: "别的用户今天还没有签到" }, "claimed"],
    ["class 其它 before the day", { code: 200, message: "其它用户今天还没有签到" }, "claimed"],
    ["class 每个 before the day", { code: 200, message: "每个用户今天还没有签到" }, "claimed"],
    ["class 每位 before the day", { code: 200, message: "每位用户今天还没有签到" }, "claimed"],
    ["class 每一位 before the day", { code: 200, message: "每一位用户今天还没有签到" }, "claimed"],
    ["class 任何一位 before the day", { code: 200, message: "任何一位用户今天还没有签到" }, "claimed"],
    ["class 各类 before the day", { code: 200, message: "各类用户今天还没有签到" }, "claimed"],
    ["class 各种 before the day", { code: 200, message: "各种用户今天还没有签到" }, "claimed"],
    ["class 各个 before the day", { code: 200, message: "各个用户今天还没有签到" }, "claimed"],
    ["class 某个 before the day", { code: 200, message: "某个用户今天还没有签到" }, "claimed"],
    ["class 那个 before the day", { code: 200, message: "那个用户今天还没有签到" }, "claimed"],
    ["class 这些 before the day", { code: 200, message: "这些用户今天还没有签到" }, "claimed"],
    ["class 那些 before the day", { code: 200, message: "那些用户今天还没有签到" }, "claimed"],
    ["class 大量 before the day", { code: 200, message: "大量用户今天还没有签到" }, "claimed"],
    ["class 多数 before the day", { code: 200, message: "多数用户今天还没有签到" }, "claimed"],
    ["class 少数 before the day", { code: 200, message: "少数用户今天还没有签到" }, "claimed"],
    ["class 多个 before the day", { code: 200, message: "多个用户今天还没有签到" }, "claimed"],
    ["class 一个 before the day", { code: 200, message: "一个用户今天还没有签到" }, "claimed"],
    ["class 两个 before the day", { code: 200, message: "两个用户今天还没有签到" }, "claimed"],
    ["class 几个 before the day", { code: 200, message: "几个用户今天还没有签到" }, "claimed"],
    ["class 普通 before the day", { code: 200, message: "普通用户今天还没有签到" }, "claimed"],
    ["class 所有 before the day", { code: 200, message: "所有用户今天还没有签到" }, "claimed"],
    ["class 全部 before the day", { code: 200, message: "全部用户今天还没有签到" }, "claimed"],
    ["class 全体 before the day", { code: 200, message: "全体用户今天还没有签到" }, "claimed"],
    ["class 部分 before the day", { code: 200, message: "部分用户今天还没有签到" }, "claimed"],
    // the same for the bracket lift head's nouns and the lift verbs: silent in the sweep
    // because no sentence in the table stood where the word is asked (2026-12-31 review).
    // 拦截 is the documented exception: a lift verb after a bare 拦截 is read as the assertion
    // until a noun of the machinery follows it, so this row pins the veto, not a lift
    ["lift named by 拦截 in a bracket", { code: 200, message: "限流（拦截已恢复正常）" }, "failed"],
    ["lift named by 防护 in a bracket", { code: 200, message: "限流（防护已恢复正常）" }, "claimed"],
    ["lift named by 阈值 in a bracket", { code: 200, message: "限流（阈值已恢复正常）" }, "claimed"],
    ["lift named by 规则 in a bracket", { code: 200, message: "限流（规则已恢复正常）" }, "claimed"],
    ["lift named by 用量 in a bracket", { code: 200, message: "限流（用量已恢复正常）" }, "claimed"],
    ["lift named by 服务 in a bracket", { code: 200, message: "限流（服务已恢复正常）" }, "claimed"],
    ["lift named by 系统 in a bracket", { code: 200, message: "限流（系统已恢复正常）" }, "claimed"],
    ["lift named by 流程 in a bracket", { code: 200, message: "限流（流程已恢复正常）" }, "claimed"],
    ["lift named by 平台 in a bracket", { code: 200, message: "限流（平台已恢复正常）" }, "claimed"],
    ["lift named by 功能 in a bracket", { code: 200, message: "限流（功能已恢复正常）" }, "claimed"],
    ["lift named by 请求 in a bracket", { code: 200, message: "限流（请求已恢复正常）" }, "claimed"],
    ["lift named by 接口 in a bracket", { code: 200, message: "限流（接口已恢复正常）" }, "claimed"],
    ["lift named by 次数 in a bracket", { code: 200, message: "限流（次数已恢复正常）" }, "claimed"],
    ["lift named by 调用 in a bracket", { code: 200, message: "限流（调用已恢复正常）" }, "claimed"],
    ["lift named by 访问 in a bracket", { code: 200, message: "限流（访问已恢复正常）" }, "claimed"],
    ["lift verb 跳过 inside a bracket", { code: 200, message: "限流（已跳过）" }, "claimed"],
    ["lift verb 处理 inside a bracket", { code: 200, message: "限流（已处理）" }, "claimed"],
    ["lift verb 解决 inside a bracket", { code: 200, message: "限流（已解决）" }, "claimed"],
    ["lift verb 剔除 inside a bracket", { code: 200, message: "限流（已剔除）" }, "claimed"],
    ["lift verb 排除 inside a bracket", { code: 200, message: "限流（已排除）" }, "claimed"],
    // a breach verb beside a machinery noun that is not a quota noun: 「耗尽」 is not only a
    // quota-tail word, and the tail arm cannot see this sentence
    ["a machinery threshold exhausted", { code: 200, message: "签到成功，限流已解除，阈值被耗尽" }, "failed"],
    ["a machinery threshold overrun", { code: 200, message: "签到成功，限流已解除，阈值被超限" }, "failed"],
    // The negation arms read a *phrase*, not a negator: 「没有失败」 and 「无失败」 still refuse,
    // because a bare outcome noun is not in the clause's denial verb list (it knows 未发生错误 /
    // 未影响数据 style denials). Widening the negator class with 无 was tried on 2026-12-31 and
    // changed nothing, so the class was left alone and these answers are pinned as measured —
    // the cheap side, and no live body of this shape has been seen. The denial AGENTS.md has
    // claimed since 2026-12-28 gets its rows here, because until now none named it.
    ["an outcome noun negated with 没有", { code: 200, message: "签到成功，没有失败" }, "failed"],
    ["an outcome noun negated with 无", { code: 200, message: "签到成功，无失败" }, "failed"],
    ["it is said no failure happened", { code: 200, message: "签到成功，未发生失败" }, "failed"],
    ["no failure happened to this condition", { code: 200, message: "签到成功，限流未发生失败" }, "failed"],
    // a token the sentence says is *about to* expire reads as a refusal: 失效 is in the
    // unconditional tier, where no tense or disclaimer is consulted (the SMS endpoint uses the
    // same word for a code that has already gone, which is why it is unconditional). Pinned as
    // measured on 2026-12-31; a body that means "soon" has not been seen.
    ["a token soon to expire", { code: 200, message: "签到成功，token 即将失效" }, "failed"],
    // the bare-word asymmetry AGENTS.md documents for `cap` in the other direction: a healthy
    // English figure naming `quota` refuses, because `quota` is the vendor's own word for the
    // thing while `cap` had to be excluded to let 「the cap is 100 requests」 land. Both ends are
    // pinned so the next reader sees the split instead of rediscovering it.
    ["a healthy figure naming quota", { code: 200, message: "签到成功，remaining quota: 50" }, "failed"],

    // four members the last round wrote off as aliases are not aliases: the
    // anaphora route needs the *noun*, so each of these goes red when the word is
    // deleted from MACHINERY even though the word is also a state word on its own
    // (2026-12-31 review, the lane that broke the claim)
    ["anaphora to 风控 as the machinery", { code: 200, message: "风控已解除，然后超出了" }, "failed"],
    ["anaphora to 频率 as the machinery", { code: 200, message: "频率已解除，然后超出了" }, "failed"],
    ["anaphora to 限频 as the machinery", { code: 200, message: "限频已解除，然后超出了" }, "failed"],
    // the cap phrase's verb-first arm: 「reached the caps」 and 「hit the caps」 are one
    // sentence said with a different verb, and only the verb list knows both
    ["a cap hit rather than exceeded", { code: 200, message: "签到成功，hit the caps" }, "failed"],
    // the 位 in the noun-head class is there for 单位, whose head 位 is; it also sees the
    // leading character of 位图 and 位置, whose heads are elsewhere — a single-character
    // class cannot tell the two apart, recorded rather than fixed (2026-12-31 review)
    ["a 单位 head after the verb", { code: 200, message: "限流已解除，超限单位已重置" }, "claimed"],
    ["a quota exhausted days ago", { code: 200, message: "签到成功，限流已解除，配额三天前就已耗尽" }, "failed"],
    // the guard lives in the quota match, so a standalone state word beside a month
    // is still read — recorded as measured, not as a solved shape
    ["下个月 with a standalone word", { code: 200, message: "签到成功，限流已解除，配额下个月才用完" }, "failed"],
    ["an allowance overrun", { code: 200, message: "签到成功，额度被突破" }, "failed"],
  ]) {
    const r = await read(body)
    // the outcome, not merely "not failed": these bodies all state the success of this
    // attempt, so a reader that lost the sentence and settled the day through the
    // already-claimed road (or left it open) would stay green under a "not failed"
    // assertion (2026-12-26 re-review)
    // the outcome, not merely "not failed": a body that says *this attempt* succeeded
    // settles as claimed, one that says the day was claimed before settles as done, and a
    // "not failed" assertion let either regression through (2026-12-26 re-review)
    // the expected outcome is each row's own third element: a text heuristic labelled
    // any message carrying 已签到 as done, and 「昨日已签到，今日签到成功」 is a claimed day
    // (2026-12-27 re-review)
    // collected rather than asserted in line: a row that fails *here* used to hide every row after
    // it, so a mutation that broke three readers reported one row and a reviewer read the other two
    // as unpinned (2026-12-31 review)
    if (r.outcome !== want) misses.push(`${label}: wanted ${want}, got ${r.outcome}`)
  }
  assert.deepEqual(misses, [], "the day's own claim stands for every row")
  // the window not being open yet is the day stated open, in the vendor's other
  // spelling of it (2026-12-24 re-review: these settled the day before)
  const notOpenMisses = []
  for (const [label, body] of [
    ["活动尚未开始", { code: 200, message: "活动尚未开始" }],
    ["签到未开始", { code: 200, data: { message: "签到未开始" } }],
    ["今日签到未开放", { code: 200, message: "今日签到未开放" }],
    ["English, not open", { code: 200, message: "The check-in is not open yet" }],
    // the bare 领 keeps its aspect particles on both sides of the question: 「今天没领
    // 了」 and 「今天未领完」 say an open day, and a list that only reads 领 before a
    // non-Han character lost them (2026-12-26 review)
    ["open 领 with 了", { code: 200, data: { isSigned: true }, message: "今天没领了" }],
    ["open 领 with 完", { code: 200, data: { isSigned: true }, message: "今天未领完" }],
    // The subject-anchored English branch dropped the bare statement entirely:
    // 「Not claimed yet」 is the whole sentence, with no "I/you/today" to anchor on, and
    // the Chinese side has a whole-sentence branch for exactly that shape. Restored
    // symmetrically on 2026-12-25 (a 188e6ff comparison run reads these three as
    // `failed` and this tree read them `claimed` before the branch came back).
    ["English, bare claim", { code: 200, message: "Not claimed yet" }],
    ["English, bare check-in", { code: 200, message: "Not checked in" }],
    ["English, bare signed", { code: 200, message: "Have not signed in yet" }],
    // the other side of the same character: 「今天没有领」 with a clause after it is the day
    // stated open, and the first cut of the fix (anchoring 领 to the end of the
    // sentence) dropped exactly that shape (2026-12-25 review; 188e6ff read it `failed`)
    ["an open 领 with a tail", { code: 200, message: "今天没有领，明天再来" }],
    // the same shape in English, which the day-open list had no branch for until this
    // round: 「Not claimed today.」 states the day open, while the same words after a
    // success sentence name some other thing
    ["English, open with a tail", { code: 200, message: "Not claimed today." }],
    // the bare statement may carry a short concession after the day and still say the
    // day is open (2026-12-27 re-review: the anchored branch demanded the sentence end)
    ["English, open with a concession", { code: 200, message: "Not claimed today, but yesterday" }],
  ]) {
    const r = await read(body)
    if (r.outcome !== "failed") notOpenMisses.push(`${label}: wanted failed, got ${r.outcome}`)
  }
  assert.deepEqual(notOpenMisses, [], "a window that has not opened is never a settled day")
  // A state word nobody disclaims is still a refusal, and the outcome tier is
  // unconditional: narrowing the asides must not quiet a real one (2026-12-25
  // review — the pair to the disclaimed table above).
  const undisclaimedMisses = []
  for (const [label, body] of [
    ["繁忙", { code: 200, data: { isSigned: true }, message: "系统繁忙，请稍后再试" }],
    ["频繁", { code: 200, data: { isSigned: true }, message: "操作频繁，请稍后再试" }],
    ["不可用", { code: 200, message: "服务不可用" }],
    ["拒绝", { code: 200, message: "访问被拒绝" }],
    ["超时", { code: 200, message: "请求超时，请稍后重试" }],
    ["错误", { code: 200, message: "验证码错误" }],
    ["风控", { code: 200, message: "触发风控，请稍后再试" }],
    // a reassurance in the NEXT clause is not a disclaimer of this one's refusal:
    // the first cut of the after window crossed commas, so these four read as asides
    // (2026-12-25 review — 「服务维护中，未发生数据丢失」 is a maintenance refusal that
    // adds that nothing was lost, and "unavailable, error cleared" is the same shape
    // in English)
    ["维护 + next-clause reassurance", { code: 200, message: "服务维护中，未发生数据丢失" }],
    ["繁忙 + next-clause reassurance", { code: 200, message: "系统繁忙，未影响其他用户" }],
    ["超时 + next-clause reassurance", { code: 200, message: "请求超时，未发生重试" }],
    ["English, error cleared", { code: 200, message: "The service is unavailable, error cleared" }],
    // the before-window stopped only at a full-width comma, so a negation reaching past an
    // ideographic comma, a colon or a bracket silenced a refusal (2026-12-25 review)
    ["past an ideographic comma", { code: 200, message: "未启用、频繁请求已生效" }],
    ["past a bracket", { code: 200, message: "未开启「限流」，本次已被拦截" }],
    ["past a half-width colon", { code: 200, message: "无权限:超时，请重试" }],
    // the same denial with the noun first: 「不存在的用户」 is 「手机号不存在」 said the other
    // way round, and neither branch of the list knew it (2026-12-25 review)
    ["不存在的用户", { code: 200, message: "不存在的用户，请核对手机号" }],
    ["未注册的账号", { code: 200, message: "该账号未注册，无法领取" }],
    // the noun is only an aside while the clause stops at it: 「限流阈值已触发」 names a
    // threshold and then says it fired, which is a refusal of this request. The first cut
    // of the compound rule stopped at the noun and settled five such bodies as claimed
    // (2026-12-25 review — the expensive direction)
    ["a threshold that fired", { code: 200, message: "签到成功，限流阈值已触发" }],
    ["a list that hit", { code: 200, message: "签到成功，风控名单已命中" }],
    ["a count that is too high", { code: 200, message: "签到成功，超时次数过多" }],
    ["a duration that exceeded", { code: 200, message: "签到成功，服务不可用时长超标" }],
    ["a window that blocks", { code: 200, message: "签到成功，系统维护窗口期间无法签到" }],
    // the window's own boundaries, measured the other way: a negation stopped by an
    // ASCII comma or a newline is still a separate clause, and a book-title bracket is
    // a bracket (2026-12-26 review)
    ["past an ASCII comma", { code: 200, message: "未启用,频繁请求已生效，签到成功" }],
    ["past a full stop and a newline", { code: 200, message: "已完成\n限流阈值已触发" }],
    ["inside book-title marks", { code: 200, message: "签到成功，未开启《限流》，本次已被拦截" }],
    // a metric is an aside only while the clause leaves it a measure: 「失败率超标」 and
    // 「失败率 100%」 say what the rate did, the way 「限流阈值已触发」 does
    ["a rate that exceeded", { code: 200, message: "签到成功，失败率超标" }],
    ["a rate at 100%", { code: 200, message: "签到成功，失败率 100%" }],
    ["an error rate at 100%", { code: 200, message: "签到成功，错误率 100%" }],
    // the quota and channel words the state list had never carried, in the shapes an SMS
    // endpoint actually answers with (2026-12-26 review: the send road refused these and
    // the check-in did not, because there was no word for them to refuse with)
    ["an exhausted quota", { code: 200, message: "今日验证码已用完" }],
    ["a reached cap", { code: 200, message: "今日发送次数已达上限" }],
    ["a frozen account", { code: 200, message: "账号被冻结，请稍后联系客服" }],
    ["a blocked channel", { code: 200, message: "短信通道被封禁" }],
    ["a congested channel", { code: 200, message: "短信通道拥堵，请稍后再试" }],
    ["an unregistered number", { code: 200, message: "该号码未注册" }],
    ["an operator cap", { code: 200, message: "operator 限频，请稍后再试" }],
    ["a quota refusal", { code: 200, message: "quota exceeded" }],
    ["a window that opened", { code: 200, message: "签到成功，系统维护窗口已开启" }],
    ["a threshold breached", { code: 200, message: "签到成功，限流阈值被击穿" }],
    ["a duration too long", { code: 200, message: "签到成功，服务不可用时长过久" }],
    // a negator that belongs to another predicate must not silence this one: 「不低」 is
    // not 「未触发」, and the widest cut of the negator rule read six refusals as asides
    // (2026-12-27 re-review)
    ["a negator on another predicate", { code: 200, message: "限流阈值不低但已触发" }],
    ["an un-updated list that hit", { code: 200, message: "风控名单未更新但已命中" }],
    // an opening bracket begins a parenthetical of its own: 「（未影响其他用户）」 is the
    // reassurance beside a refusal, not the noun's own lifting
    ["a reassurance in brackets", { code: 200, message: "系统繁忙（未影响其他用户）" }],
    // the passive without 被: 「本次请求已拦截」 says the same thing, and only the
    // 已拦截 spelling of the word carried it (2026-12-27 re-review)
    ["a request already intercepted", { code: 200, message: "签到成功，本次请求已拦截" }],
    // the lift is a clause about something else, and the clause then says the condition
    // fired: 「限流状态正常但已触发」 is a limit that triggered (2026-12-27 re-review, and
    // the same reason 「系统维护正常进行」 is a window that is running)
    ["a normal state, then a trigger", { code: 200, message: "签到成功，限流状态正常但已触发" }],
    ["maintenance proceeding normally", { code: 200, message: "服务维护正常进行中" }],
    ["an irrelevant limit that fired", { code: 200, message: "限流不相干但已触发" }],
    // a double negation affirms: 并非未触发 is 触发
    ["a denial of a denial", { code: 200, message: "签到成功，限流并非未触发" }],
    ["a rate the sentence names", { code: 200, message: "签到成功，操作频率超限" }],
    // a bracket that names the condition being live is a clause of its own, even when the
    // noun sits in another one first: 「无权限（限流已触发）」 is the limit firing, not the
    // permission being fine; and a bracket that names *another* thing lifted is not this
    // noun's lifting (2026-12-27 re-review — both read as asides before)
    ["a live condition in the permission bracket", { code: 200, message: "无权限（限流已触发）" }],
    ["a bracket about an old record", { code: 200, message: "限流（已被清理的旧记录）" }],
    // a bracket whose denial has its own subject is another clause, and a verb asserted
    // after the bracket is asserted (2026-12-27 re-review: the bracket rule silenced both)
    ["a bracket naming another subject", { code: 200, message: "签到成功，限流（其他系统未开启）" }],
    ["a device that was never set", { code: 200, message: "签到成功，超时（客户端未设置）" }],
    ["a denial in brackets, then the trigger", { code: 200, message: "签到成功，限流（未触发）但已触发" }],
    ["a lift, then the trigger", { code: 200, message: "签到成功，限流正常，已触发" }],
    // the negation must be the clause's own: 但没有触发 says the limit did not fire, and
    // says it about something else
    ["a denial behind an adversative", { code: 200, message: "签到成功，限流但没有触发" }],
    // an ASCII full stop divides a clause the same way the Chinese one does; a digit on the
    // far side is a decimal, not a stop (the row 「已处理 3.5 个限流」 above is that case)
    ["a stop either width before the noun", { code: 200, message: "未开启.限流阈值已触发" }],
    // a double negation affirms, and 才怪 takes the denial back
    ["no limit that does not fire", { code: 200, message: "签到成功，限流无不触发" }],
    ["a denial said ironically", { code: 200, message: "签到成功，限流不触发才怪" }],
    // a decimal is not a clause stop: the threshold's own clause still says it fired
    // (2026-12-27 re-review: the acted rule split 10.0 at the period)
    ["a decimal threshold that fired", { code: 200, message: "限流阈值 10.0 已触发" }],
    ["an address, then the trigger", { code: 200, message: "限流阈值 ip 10.0.0.1 已触发" }],
    ["a numbered clause", { code: 200, message: "签到成功，限流阈值1.已触发" }],
    // a lift that is negated is the condition still standing; a lift about another noun is not
    // this noun's lift (2026-12-27 re-review)
    ["a fault not lifted", { code: 200, message: "签到成功，限流（故障未解除）" }],
    ["not lifted", { code: 200, message: "签到成功，限流（未解除）" }],
    ["not lifted yet", { code: 200, message: "签到成功，限流（暂未解除）" }],
    ["not restored", { code: 200, message: "签到成功，限流（未恢复正常）" }],
    ["not normal", { code: 200, message: "签到成功，限流（并不正常）" }],
    ["state not normal", { code: 200, message: "签到成功，限流（状态并非正常）" }],
    ["another system is fine", { code: 200, message: "签到成功，限流（其他系统正常）" }],
    ["the network is fine", { code: 200, message: "签到成功，限流（网络状态良好）" }],
    ["a client-side lift beside a denial", { code: 200, message: "签到成功，限流（未触发、客户端正常）" }],
    ["an account lift beside a denial", { code: 200, message: "签到成功，限流（未触发,账号正常）" }],
    // the bracket's noun prefix: a subject that is not the condition's own
    ["that account", { code: 200, message: "签到成功，限流（该账号未开启）" }],
    ["that membership", { code: 200, message: "签到成功，限流（此会员未开启）" }],
    ["an outside account", { code: 200, message: "签到成功，限流（外部账号未触发）" }],
    ["a system user", { code: 200, message: "签到成功，限流（系统用户未触发）" }],
    ["a downstream system", { code: 200, message: "签到成功，限流（下游系统未开启）" }],
    ["someone else", { code: 200, message: "签到成功，限流（他人未触发）" }],
    ["the database", { code: 200, message: "签到成功，限流（数据库未触发）" }],
    ["this service", { code: 200, message: "签到成功，限流（本服务未触发）" }],
    ["a user", { code: 200, message: "签到成功，限流（用户未触发）" }],
    // the modal 会/能 inside a noun is not a modal: the machinery still fires
    ["smart interception", { code: 200, message: "限流已解除，智能拦截已开启" }],
    ["a capability", { code: 200, message: "限流已解除，防护能力已生效" }],
    ["a feature", { code: 200, message: "限流已解除，功能已生效" }],
    // 发生/影响 with somebody else as the object
    ["no one else affected", { code: 200, message: "签到成功，限流（未影响他人）" }],
    ["the business unaffected", { code: 200, message: "签到成功，限流（未影响业务）" }],
    ["users unaffected", { code: 200, message: "签到成功，限流（未影响用户）" }],
    // 才怪 with a comma or a stop is the same retort
    ["a retort after a comma", { code: 200, message: "限流不触发，才怪" }],
    ["a retort after a comma, denied", { code: 200, message: "限流未触发，才怪" }],
    ["a retort after a lift", { code: 200, message: "限流正常，才怪" }],
    ["a retort after a full stop", { code: 200, message: "限流未触发。才怪" }],
    ["a period between clauses", { code: 200, message: "限流已解除，会议已取消.黑名单生效" }],
    // a lift that is itself negated says the condition is still there: the clause's own
    // 已/未 distinction, not the bracket's (2026-12-27 re-review: 294 spellings read the
    // other way while the bracketed twin was already pinned as a refusal)
    ["the limit not lifted", { code: 200, message: "签到成功，限流未解除" }],
    ["the limit not lifted yet", { code: 200, message: "签到成功，限流尚未解除" }],
    ["maintenance not finished", { code: 200, message: "签到成功，维护未完成" }],
    ["the gate not closed", { code: 200, message: "签到成功，限流未关闭" }],
    ["a lift negated in front of the noun", { code: 200, message: "签到成功，未解除限流" }],
    ["a state said not to be normal", { code: 200, message: "签到成功，限流不正常" }],
    ["a negated lift, then a real one", { code: 200, message: "签到成功，限流（未解除）但已恢复" }],
    // a bracket whose denial turns around inside itself still says the condition hit
    ["a denial that takes itself back", { code: 200, message: "签到成功，限流（未触发但已命中）" }],
    // a second segment that is not a denial turns the bracket into a clause of its own
    ["a denial, then a hedge", { code: 200, message: "签到成功，限流（未触发、请稍候）" }],
    // the bracket's own tail is read, not skipped: a verb glued behind the denial is the
    // noun asserted (2026-12-27 re-review: the leading-bracket strip hid it)
    ["a denial with the verb repeated", { code: 200, message: "签到成功，限流（未命中命中）" }],
    // 才怪 takes a denial back only in the clause that carries it
    ["a talk about a trigger", { code: 200, message: "限流不触发才怪" }],
    ["a timeout with its reason bracketed", { code: 200, message: "无权限（超时）" }],
    // a wrapping pair and a label colon are not clause boundaries: the predicate they
    // carry belongs to the noun in front of them. Reading them as edges settled a refused
    // day as claimed — and the square-bracket twin of the same sentence still refused,
    // which is a character choice rather than a reading (2026-12-26 re-review)
    ["a predicate in round brackets", { code: 200, message: "签到成功，限流阈值（已触发）" }],
    ["a predicate after a label colon", { code: 200, message: "签到成功，限流阈值：已触发" }],
    // the bare inability and the passive block had words in the predicate list and none in
    // the condition list, so 「今日无法签到」 alone read as no refusal at all
    ["the day cannot be claimed", { code: 200, message: "维护结束，今日无法签到" }],
    ["a request that was intercepted", { code: 200, message: "限流规则已清理，本次请求被拦截" }],
    ["a dead channel", { code: 200, message: "验证码已发送，通道已失效" }],
    // the three windows now stop at the same edges, ASCII full stop and newline included:
    // 「系统繁忙.维护已完成」 read as an aside while its full-width twin refused
    // the ASCII full stop is an edge in both windows: a disclaimer written after a stop
    // belongs to the next clause, and the after-window's class had to carry the point to
    // agree with the sentence split (2026-12-26 re-review)
    ["an ASCII stop before the disclaimer", { code: 200, message: "系统繁忙.维护已完成" }],
    ["a newline between clauses", { code: 200, message: "签到成功，限流\n已解除，请重试" }],
  ]) {
    const r = await read(body)
    if (r.outcome !== "failed") undisclaimedMisses.push(`${label}: wanted failed, got ${r.outcome}`)
  }
  assert.deepEqual(undisclaimedMisses, [], "an undisclaimed state word refuses in every row")
  // where the day's own claim and a denial of something else are both in the body,
  // the claim is what settles it — the priority inside claimDenied, and the card's
  // row answers the same way (2026-12-25 review: reverting either half of that
  // ordering alone left every row above green, so these two lines are its pin).
  // a claim stated by *code* ranks like a claim stated in words: the card's row read
  // the code and said 今天已领 while the hook read the sentence and said `failed`, so
  // magpie re-asked a day the vendor had closed (2026-12-25 review)
  const byCode = await read({ code: 200, data: { code: "already_claimed", isSigned: false, message: "今天还没有领取", retry_after: 3600 } })
  assert.equal(byCode.outcome, "done", "the code states the claim, the sentence does not cancel it")
  const byCodeEnglish = await read({ code: 200, data: { code: "Already-Claimed", isSigned: false, message: "You have not claimed yet", retry_after: 3600 } })
  assert.equal(byCodeEnglish.outcome, "done", "the same in the other language, and in the rewritten case")
  const both = await read({ code: 400, message: "今天已签到，今天还没有领取", data: { retry_after: 86000 } })
  assert.equal(both.outcome, "done", "the day's claim outranks the denial beside it")
  const bothEnglish = await read({ code: 400, message: "Already checked in today. You have not claimed.", data: { retry_after: 86000 } })
  assert.equal(bothEnglish.outcome, "done", "and the same in the other language")
  // the other side: a 200 that says the day is already claimed is not a new
  // claim. It was read as one — a claimed outcome over a day that had already
  // been settled, with a credit of 0.
  const twice = await read({ code: 200, data: { message: "24小时内仅可领取一次", retry_after: 3600 } })
  assert.equal(twice.outcome, "done", "a success code beside the already-claimed words is that day, not a second claim")
  assert.equal(twice.message, "今天已领，1 小时后可再领")
})

test("an activity's numbers are read the way every other vendor number is", async () => {
  // free_until and remaining_quota were the two fields read with `typeof ===
  // "number"` while every other number in the plugin goes through numOf. A
  // vendor spelling either as a string made the activity vanish from the card
  // without a word — the hardest kind of fault to see.
  const now = Math.floor(Date.now() / 1000)
  const p = await CodarPlugin()
  const u = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
      "/v1/daily-sign/status": { body: { code: 200, data: { isSigned: true, retry_after: 60 } } },
      "/api/codar/activities/mine": {
        body: {
          code: 200,
          data: [
            { free_until: String(now + 3600), remaining_quota: "3", user_quota_limit: "10", model_ids: ["a"] },
            { free_until: String(now + 3600), remaining_quota: "0", user_quota_limit: "10", model_ids: ["b"] },
            { free_until: "later", remaining_quota: null, model_ids: ["c"] },
          ],
        },
      },
    },
    async () => p.auth.usage(auth),
  )
  const free = u.windows.filter((w) => w.name.startsWith("免费模型"))
  assert.equal(free.length, 1, "a string-wrapped time is a time; a spent string quota still ends the activity; a word is not a time")
  assert.equal(free[0].amount, 7, "and the share is the two numbers the strings spelled")
  assert.equal(free[0].limit, 10)
  assert.equal(free[0].display, "免费使用中，已用 7 / 10")
})

test("a name cut to fit the card never ends mid-character", () => {
  // 120 UTF-16 units can end between the halves of a surrogate pair, and the
  // lone high surrogate that leaves behind is a character nobody wrote:
  // JSON carries it as \ud83d and the host's decoder draws U+FFFD. The cut is
  // by code point, so each emoji is one of the 120 and none is halved.
  const emoji = "😀".repeat(130) // 130 code points, 260 UTF-16 units
  const cleaned = cleanText(emoji)
  assert.equal(Array.from(cleaned).length, 120, "120 characters, not 120 code units")
  assert.equal(cleaned, "😀".repeat(120), "and every one of them whole")
  assert.equal(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(cleaned), false, "no lone high surrogate is left behind")
  // a name already inside the limit is untouched
  assert.equal(cleanText("😀".repeat(70)), "😀".repeat(70), "70 whole pairs stay as they are")
})

test("a self-written model entry gets the id its key names", async () => {
  // The host builds every model row from m.id; a hand-written entry that
  // names only `name` used to reach it with an id of undefined.
  const p = await CodarPlugin()
  const config = { provider: { codar: { models: { "my-model": { name: "自建", provider: { api: "https://my.example/v1" } } } } } }
  await p.config(config)
  const mine = config.provider.codar.models["my-model"]
  assert.equal(mine.id, "my-model", "the key is the id the host reads")
  assert.equal(mine.name, "自建", "and the user's own fields are kept beside it")
  assert.equal(mine.provider.api, "https://my.example/v1")
  // an entry that names its own id keeps it: the key is only the fallback
  const named = { provider: { codar: { models: { "k": { id: "other", name: "Other" } } } } }
  await p.config(named)
  assert.equal(named.provider.codar.models.k.id, "other", "an id the user wrote is never overwritten by the key")
})

test("the generator cuts a wrapped or payload-only token out of what it says", async () => {
  // The generator's failure path used to split on the exact token string; a
  // server that wrapped the credential or quoted back only its payload would
  // have had it printed into a CI log. It now cuts by the JWT's shape, the
  // same rule the plugin's own messages use.
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url")
  const jwt = `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ username: "user_1", exp: Math.floor(Date.now() / 1000) + 3600 })}.sig`
  const folded = jwt.match(/.{1,24}/g).join("\n")
  for (const [label, said] of [
    ["the token folded", `bad key ${folded}`],
    ["only its payload", `bad key ${jwt.split(".")[1]}`],
  ]) {
    const { exit, logs } = await genRun({ body: undefined, throwOnFetch: new Error(said), token: jwt })
    assert.equal(exit, 2, `${label}: a failed fetch is still exit 2`)
    const said2 = logs.join("\n")
    assert.doesNotMatch(said2, /eyJ[\w-]{10,}/, `${label}: no credential reaches the log`)
    assert.match(said2, /…/, `${label}: and the place it was is marked`)
  }
})

test("a token in a record's object key is cut before it is written", async () => {
  // withoutToken scrubbed every value but not the keys of an object: a
  // credential the gateway echoed as an object key inside a record (say, in
  // the input_modalities array) was written whole into the committed file.
  const token = mkToken({ username: "user_1", exp: Math.floor(Date.now() / 1000) + 86400 })
  const { exit, after, logs } = await genRun({
    token,
    body: {
      code: 200,
      data: [
        { id: "model-safe", display_name: "Safe", context_window: 1000, input_modalities: [{ [token]: "text" }], output_modalities: ["text"], request_schema: { properties: { max_tokens: { maximum: 10 } } } },
        { id: "auto", display_name: "Auto", context_window: 128000 },
      ],
    },
  })
  assert.equal(exit, 0, "the answer still writes")
  assert.equal(String(after).includes(token), false, "the token echoed as an object key is not written")
  assert.equal(logs.join("\n").includes(token), false, "nor printed")
  assert.match(String(after), /"input": \[\s*"text"\s*\]/, "a modality the host does not know is dropped, not carried")

  // …and a token folded into a field the record keeps is cut, not dropped
  const foldedName = [...token].join("\u180e")
  const named = await genRun({
    token,
    body: { code: 200, data: [{ id: "model-named", display_name: `early access ${foldedName}`, context_window: 1000, output_modalities: ["text"] }] },
  })
  assert.equal(named.exit, 0)
  assert.equal(String(named.after).includes(token), false, "a token folded at U+180E is not written")
  assert.match(String(named.after), /early access …/, "and the place it was is marked")

  // and a branch nested past the walk's own depth is cut whole, not handed on
  // raw: the old cap returned the subtree untouched, which is another way the
  // token reached the file.
  let deep = { text: token }
  for (let i = 0; i < 80; i++) deep = { nest: deep }
  const far = await genRun({
    token,
    body: { code: 200, data: [{ id: "model-deep", display_name: "Deep", context_window: 1000, input_modalities: [deep], output_modalities: ["text"] }] },
  })
  assert.equal(far.exit, 0)
  assert.equal(String(far.after).includes(token), false, "a token past the depth cap is not written either")
})

test("the generator cuts a token the vendor wrapped inside a catalog field", async () => {
  // The fields of a vendor answer are written into a committed file, so an
  // echo of the account's own token there would land in the repository. The
  // generator cut only the contiguous copy: a gateway that wraps the token
  // every 20 characters left no such copy, and the rest of the key was
  // written out. It now cuts the plugin's way (cutKey), which follows the key
  // through whitespace and control characters folded between its characters.
  const token = mkToken({ username: "user_1", exp: Math.floor(Date.now() / 1000) + 86400 })
  for (const [label, wrap] of [
    ["at a space every 20 characters", (t) => t.match(/.{1,20}/g).join(" ")],
    ["at a newline every 16", (t) => t.match(/.{1,16}/g).join("\n")],
  ]) {
    const echoed = wrap(token)
    const { exit, after, logs } = await genRun({
      token,
      body: {
        code: 200,
        data: [
          { id: "gpt-6.1-sol", display_name: `early access ${echoed}`, context_window: 128000, request_schema: { properties: { max_tokens: { maximum: 8192 } } } },
          { id: "auto", display_name: "Auto", context_window: 128000 },
        ],
      },
    })
    assert.equal(exit, 0, `${label}: the answer is still written`)
    for (const piece of echoed.split(/[\s\n]+/).filter((p) => p.length >= 8)) {
      assert.equal(String(after).includes(piece), false, `${label}: no piece of the wrapped token is written (${piece})`)
      assert.equal(logs.join("\n").includes(piece), false, `${label}: nor printed`)
    }
    assert.match(String(after), /early access …/, `${label}: the place it was is marked`)
  }
})

test("a failure word covers an English negation of any width", async () => {
  // "not successful" was the only negation the veto knew; the same sentence
  // written as "this is not a success", "no confirmation yet" or "sign-in did not
  // succeed" carried a success word and no veto, and settled the day as
  // claimed at zero points.
  const p = await CodarPlugin()
  const read = (body) =>
    withFetch(
      {
        "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
        "/v1/daily-sign": { body },
      },
      async () => p.auth.checkin(auth),
    )
  for (const message of [
    "This is not a success",
    "this check-in is not a success",
    "No confirmation of success yet, please retry",
    "the sign-in did not succeed",
    "sign-in has never been successful",
    "check-in wasn't successful",
    "we cannot confirm success right now",
    "not successful",
    "did not succeed",
    // a typographic apostrophe, and the bare verb with its own endings: the
    // veto listed "did not succeed" and "succe(ss|ssful|eded)" only, so a
    // card that said these settled the day at zero points
    "Check-in didn’t succeed",
    "wasn’t successful",
    "can’t confirm success",
    "the sign-in didn't succeed",
    // the negation written after the success word, which the veto only knew
    // in front of it: "success not confirmed" carried a success word and no
    // veto, and settled the day at zero points
    "check-in success not confirmed",
    "success was not achieved",
    "success hasn’t been confirmed",
    "sign-in success could not be verified",
    "签到成功未确认",
    "签到成功尚未到账",
  ]) {
    const r = await read({ message })
    assert.equal(r.outcome, "failed", `${message} is not a claim`)
  }
  // a success said on its own is still one, and the line stops at the
  // sentence's end: a note after a full stop is not a veto on success
  for (const message of [
    "领取成功",
    "Sign-in successful",
    "Check-in successful. No points were added",
    "Check-in succeeded",
    "check-in succeeds",
    // an aside after a comma is a note about the claim, not a veto on it
    "Check-in successful, no points were added",
    "领取成功，未使用的积分明天清零",
  ]) {
    const r = await read({ message })
    assert.equal(r.outcome, "claimed", `${message} is a claim`)
  }
})

test("the readings no test used to pin, spelled out one by one", () => {
  // Each of these is a branch the suite stayed green without: deleting it
  // changed what a card says, and nothing went red.
  //
  // saidBy reads eight spellings; five were covered. The three below are the
  // ones a vendor actually uses for a refusal.
  assert.equal(saidBy({ error: "boom" }), "boom", "a refusal spelled `error`")
  assert.equal(saidBy({ data: { error: "boom" } }), "boom", "and one under data")
  assert.equal(saidBy({ data: { detail: "why" } }), "why", "and `detail` under data")
  // the order is the client's (app.asar's vo): a top-level field wins over the
  // same name under data, whatever order the object was written in
  assert.equal(saidBy({ data: { message: "inner" }, msg: "outer" }), "outer", "a top-level msg beats data.message")
  assert.equal(saidBy({ detail: "d", message: "m" }), "m", "and message comes before detail")
  assert.equal(saidBy({ message: "   ", msg: "real" }), "real", "a blank string is not words")
  assert.equal(saidBy("nope"), "", "and a body that is not an object says nothing")

  // secsOf directly: every call site guards the zero, so its own reading of
  // "not stated" was never asked.
  assert.equal(secsOf(0), 0, "a zero is not a wait")
  assert.equal(secsOf(-1), 0, "nor is a negative")
  assert.equal(secsOf(true), 0, "nor is a boolean: Number(true) is 1 second nobody stated")
  assert.equal(secsOf([3600]), 0, "nor is a one-element array")
  assert.equal(secsOf(""), 0, "nor is a blank string")
  assert.equal(secsOf("3600"), 3600, "a number spelled as a string is one")
  assert.equal(secsOf(3600), 3600)
  // the check-in's week ceiling, at the instant it bites
  // The ceiling is the day's, not a week's: past a day and a bit a rolling
  // 24-hour window cannot produce the number, and honouring it would settle six
  // reopenable days (2026-12-31 review, which also found the row below pinning it).
  assert.equal(checkinWaitSecs(26 * 3600), 26 * 3600, "a day and two hours is a wait this window can name")
  assert.equal(checkinWaitSecs(26 * 3600 + 1), 0, "one second past it is not")
  assert.equal(checkinWaitSecs(7 * 24 * 3600 + 1), 0, "one second past it is not")

  // humanSecs' own ceiling: the last second both ends accept is said, the
  // next one is not.
  assert.match(humanSecs(253402300799), /天/, "the last instant a card can hold is said as a wait")
  assert.equal(humanSecs(253402300800), "", "one second past the calendar is said as nothing, not as year 10000")

  // cleanText's control-character classes: only four of them had a test, so
  // half the regex could have been deleted in silence. C1, the soft hyphen,
  // the line and paragraph separators, the bidi isolates and the BOM alike
  // are one space on a card.
  for (const [label, ch] of [
    ["a C1 control", "\u0085"],
    ["a soft hyphen", "­"],
    ["a line separator", " "],
    ["a bidi isolate", "⁦"],
    ["a byte-order mark", "﻿"],
    ["an interlinear annotation", "￹"],
  ]) {
    assert.equal(cleanText(`a${ch}b`), "a b", `${label} is a space on a card, not a character`)
  }
})

test("a 200 with nothing in it is a failure with a reason, not a crash", async () => {
  // text() empty is its own branch: JSON.parse("") would throw, so the plugin
  // decides on the empty string first. A card that says nothing at all over a
  // blank 200 would be worse than a sentence.
  const p = await CodarPlugin()
  const blank = () => new Promise((ok) => ok(new Response("", { status: 200 })))
  const real = globalThis.fetch
  globalThis.fetch = async (url) => (String(url).includes("/v1/gettoken") ? blank() : blank())
  try {
    const u = await p.auth.usage(auth)
    assert.match(u.error, /不是 JSON|失败/, "a blank answer is said as what it is")
    assert.ok(u.error, "and not as an empty card")
  } finally {
    globalThis.fetch = real
  }
})

test("a status or activity read that never answers does not sink the card", async () => {
  // Both are extra information: the points read is the card. Their promises
  // are read through allSettled, so a rejection (a timeout, a dropped socket)
  // is dropped while the card still comes out of the points. Only the
  // answered-with-500 shape was pinned; the rejected one was read from code.
  const p = await CodarPlugin()
  const real = globalThis.fetch
  globalThis.fetch = async (url) => {
    const u = String(url)
    if (u.includes("/v1/gettoken")) return new Response(JSON.stringify({ code: 200, token: 77, agent_token: 5 }), { status: 200 })
    throw new TypeError("fetch failed")
  }
  try {
    const u = await p.auth.usage(auth)
    assert.equal(u.error, undefined, "the points still make a card")
    assert.match(u.balance, /77 点/, "with the balance they answered")
    assert.equal(u.windows.filter((w) => w.name === "每日签到").length, 0, "a status read that never came back draws no row")
    assert.equal(u.windows.filter((w) => w.name.startsWith("免费模型")).length, 0, "and neither does an activity read")
  } finally {
    globalThis.fetch = real
  }
})

test("a restriction's word is read whatever its case, as the gate's is", async () => {
  // clientGated has always lower-cased the word it compares (a gateway that
  // rewrote CLIENT_NOT_SUPPORTED once read as an ordinary failure); the
  // account restriction's readers compared the strict lowercase spelling at
  // a dozen places. ACCOUNT_RESTRICTED then fell through to a generic
  // failure or, worse, was read as an expiry by the sibling word — and the
  // fix the card would offer was a re-login a restriction does not answer.
  const { restrictedWord, gateWithin, restricted } = testables
  assert.equal(restrictedWord("ACCOUNT_RESTRICTED"), true)
  assert.equal(restrictedWord("account_restricted"), true)
  assert.equal(restrictedWord(" Account_Restricted "), true, "the padded spelling, as errorCodeOf answers it")
  assert.equal(restrictedWord("invalid_token"), false, "one word is not the other")
  assert.equal(restricted({ code: "ACCOUNT_RESTRICTED" }), true, "a thrown code reads too")

  const p = await CodarPlugin()
  const upper = () => new Response(JSON.stringify({ detail: { code: "ACCOUNT_RESTRICTED", message: "API access is restricted." } }), { status:403, headers: { "Content-Type": "application/json" } })
  const r = await withFetch({ "POST /v1/daily-sign": upper }, async () => p.auth.checkin(auth))
  assert.match(r.message, /account_restricted/, "the check-in names the restriction")
  assert.ok(!/过期/.test(r.message), "and does not call it an expiry")
  const u = await withFetch(
    {
      "/v1/gettoken": upper,
      "/v1/agent/balance": upper,
      "/v1/daily-sign/status": { body: { code: 200, data: { isSigned: true } } },
      "/api/codar/activities/mine": { body: { code: 200, data: [] } },
    },
    async () => p.auth.usage(auth),
  )
  assert.match(u.error ?? "", /受限|support/)
  assert.equal(u.signIn ?? "", "", "an upper-cased restriction does not sign the account out")

  // the expiry words keep their own rule: they are matched case-insensitively
  // too, so INVALID_TOKEN is an expiry, not a generic failure
  const expiredWord = () => new Response(JSON.stringify({ code: 200, message: "Token has expired", data: { code: "INVALID_TOKEN" } }), { status: 200, headers: { "Content-Type": "application/json" } })
  const x = await withFetch({ "/v1/gettoken": expiredWord }, async () => p.auth.usage(auth))
  assert.match(x.error ?? "", /过期/, "the upper-cased expiry word still reads as an expiry")

  // and on the check-in's three word reads: the deep pair (801), the 400
  // beside a wait (983) and the 2xx early read (1153) compared the lowercase
  // spellings only, so INVALID_TOKEN answered a generic failure where the
  // vendor said the sign-in died — the same miss the balance readers had.
  const deep = { "POST /v1/daily-sign": { body: { code: 200, message: "签到", data: { code: "INVALID_TOKEN" } } } }
  const rd = await withFetch(deep, async () => p.auth.checkin(auth))
  assert.match(rd.message, /过期/, "the deep refusal word, upper-cased, is the day's expiry")
  const flat = { "POST /v1/daily-sign": { body: { code: "INVALID_TOKEN", message: "token is dead", retry_after: 60 } } }
  const rf = await withFetch(flat, async () => p.auth.checkin(auth))
  assert.match(rf.message, /过期/, "the flat refusal word, upper-cased, is an expiry too")
})

test("a word where a number belongs is not a wait, on any of the four fields", () => {
  // numOf accepts numbers and numeric strings; a boolean, an array and an
  // object are none of them. Every field read with it had its own guard, but
  // the reader itself was only pinned through secsOf.
  const now = Math.floor(Date.now() / 1000)
  const running = runningActivities({
    code: 200,
    data: [
      { free_until: now + 3600, remaining_quota: true, user_quota_limit: true, model_ids: ["a"] },
      { free_until: [now + 3600], remaining_quota: null, model_ids: ["b"] },
      { free_until: { at: now + 3600 }, remaining_quota: null, model_ids: ["c"] },
      { free_until: now + 3600, remaining_quota: 5, user_quota_limit: 10, model_ids: ["d"] },
    ],
  })
  assert.deepEqual(running.map((a) => a.model_ids[0]), ["d"], "a boolean, an array and an object are not times; an unreadable quota is not drawn")
  assert.equal(secsOf(true), 0, "and it is the reading that refuses them, not a comparison that happens to")
})

test("an activity whose remaining quota cannot be read is not drawn as unlimited", () => {

  // remaining_quota is not that, and drawing it as unlimited states something
  // the vendor did not. A null (the vendor's "no quota") is still unlimited,
  // and a readable number is still drawn.
  const now = Math.floor(Date.now() / 1000)
  const data = runningActivities({
    code: 200,
    data: [
      { free_until: now + 3600, remaining_quota: "many", model_ids: ["x"] },
      { free_until: now + 3600, remaining_quota: null, model_ids: ["y"] },
      { free_until: now + 3600, remaining_quota: "12", model_ids: ["z"] },
    ],
  })
  assert.deepEqual(data.map((a) => a.model_ids[0]), ["y", "z"], "an unreadable quota is hidden, a null and a number are not")
})

// ---- readings the review found unpinned -----------------------------------

test("a business code a JSON number cannot hold is still a code", async () => {
  // `1e999` is legal JSON and parses to Infinity. Every gate was written
  // `Number.isFinite(code) && code !== 200`, so a refusal that stated this
  // code was read as one that stated no code at all: the catalog, the
  // activities, the free model, the balances and the check-in were served
  // from answers that had just refused them.
  assert.equal(codeOf(1e999), Infinity)
  assert.equal(catalogOf({ code: 1e999, data: [{ id: "m", protocol: { type: "openai_chat_completions" }, context_window: 1 }] }, "eyJabcdefghijklmnopqrstuvwxyz0123456789"), null, "a catalog refusal is not a catalog")
  assert.deepEqual(runningActivities({ code: 1e999, data: [{ free_until: Math.floor(Date.now() / 1000) + 3600, model_ids: ["a"] }] }), [], "nor an activities list")
  assert.equal(freeModelOf({ code: 1e999, data: { status: "available", activity_id: "a" } }), null, "nor a campaign")
  // JSON.stringify turns Infinity into null, so the bodies go out as text.
  const raw = (text) => () => new Response(text, { status: 200, headers: { "Content-Type": "application/json" } })
  const p = await CodarPlugin()
  // A code the reader turned into Infinity is named with the number
  // the vendor wrote when the answer carried that spelling as a string,
  // even when the string sits one level under error.detail (2026-12-21
  // review). A JSON number that already parsed to Infinity has lost its
  // spelling, and stays Infinity.
  assert.equal(testables.refusalOf({ code: "1e999" }).message, "code 1e999")
  assert.equal(testables.refusalOf({ code: 1e999 }).message, "code Infinity")
  assert.equal(testables.refusalOf({ code: 200, error: { detail: { code: "1e999" } } }).message, "code 1e999")
  // The card's day row asks the same question of the status answer's own
  // codes: a stated 1e999 is a refusal there too, not a number to skip.
  // The row lives in the windows the usage card draws, so that is what
  // says "settled" — checking signIn would read a field this card does
  // not carry and pass for any answer.
  const infStatus = await withFetch(
    { "/v1/gettoken": { body: { code: 200, token: 5, agent_token: 0 } }, "/v1/daily-sign/status": raw('{"code":1e999,"data":{"isSigned":true,"retry_after":3600}}'), "/api/codar/activities/mine": { body: { code: 200, data: [] } } },
    async () => p.auth.usage(auth),
  )
  assert.equal(infStatus.error, undefined, "the status answer is not an error card")
  assert.equal(
    (infStatus.windows ?? []).some((w) => w.name === "每日签到" && /今天已领/.test(w.display ?? "")),
    false,
    "a status stating 1e999 draws no settled day",
  )
  const r = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 5, agent_token: 0 } },
      "/v1/daily-sign": raw('{"code":1e999,"success":true,"message":"签到成功"}'),
    },
    async () => p.auth.checkin(auth),
  )
  assert.equal(r.outcome, "failed", "a check-in stating this code is not this attempt's claim")
  const u = await withFetch({ "/v1/gettoken": raw('{"code":1e999,"token":500,"agent_token":0}') }, async () => p.auth.usage(auth))
  assert.ok(u.error, "and a balance read stating it is not a balance")
})

test("the claim row's next-claim time is that many seconds from now, in ms", async () => {
  // The sign-in's `until` had a tight reading (>= before + 3600s); the row this
  // same rule builds for the card did not — only "> Date.now()", which a
  // millisecond/second slip of 1000x still passes. A two-hour wait that came
  // out as 7.2 seconds would tell the user to claim again in a moment.
  const p = await CodarPlugin()
  const before = Date.now()
  const u = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 1, agent_token: 0 } },
      "/v1/daily-sign/status": { body: { code: 200, data: { isSigned: true, retry_after: 7200 } } },
      "/api/codar/activities/mine": { body: { code: 200, data: [] } },
    },
    async () => p.auth.usage(auth),
  )
  const win = u.windows.find((w) => w.name === "每日签到")
  const gap = win.resetsAt - before
  assert.ok(Math.abs(gap - 7200 * 1000) < 2000, `a two-hour wait is 7.2e6 ms, not 7.2e3 (got ${gap})`)
})

test("a user's model field that is not a map is taken as written, not spread into one", () => {
  // mergeModel folds the user's entry into the catalog's at every depth. The
  // guard on `theirs` is load-bearing: without it a nested value the user
  // wrote as a string is handed to Object.entries, which spreads a string by
  // index — {0:"h",1:"t",…} beside the catalog's npm — and the host then sends
  // that model to an address nobody set.
  const merged = mergeModel({ provider: { npm: "@ai-sdk/anthropic" } }, { provider: "https://my-proxy.example/v1" })
  assert.equal(merged.provider, "https://my-proxy.example/v1", "the string the user wrote, not a map of its characters")
  assert.deepEqual(merged, { provider: "https://my-proxy.example/v1" })
})

test("a space inside a key is not visible ASCII either", () => {
  // tokenOf refuses anything that cannot go in a header, and a space is the
  // one character a trimmed key can still carry inside it. Sent, fetch quotes
  // the whole header value — the key — back in an error magpie logs.
  assert.equal(tokenOf({ type: "api", key: "eyJhbG ciOi.abc" }), "", "an inner space is refused, as a newline is")
  assert.equal(tokenOf({ type: "api", key: "  eyJabc.def.ghi  " }), "eyJabc.def.ghi", "the surrounding ones are trimmed, as before")
})

test("an agent figure the first read leaves out is read from the second", async () => {
  // The vendor keeps the two balances in separate reads, and its own client
  // takes the agent one from /v1/agent/balance when /v1/gettoken didn't give
  // it (app.asar's S0). Measured the same day: both answer 4000.
  const p = await CodarPlugin()
  const u = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 500 } },
      "/v1/agent/balance": { body: { code: 200, message: "Success", data: { username: "user_1", agent_balance: 1970 } } },
      "/v1/daily-sign/status": { body: { code: 200, data: { isSigned: true, retry_after: 60 } } },
      "/api/codar/activities/mine": { body: { code: 200, data: [] } },
    },
    async () => p.auth.usage(auth),
  )
  assert.equal(u.error, undefined)
  assert.equal(u.balance, "500 点 · Agent 1970 点 可用", "the agent figure the second endpoint names")
  assert.equal(u.windows.find((w) => w.name === "点数余额").balance, 500, "and the wallet is still the first read's")
})

test("a dead balance read still leaves the agent figure, and does not blank the card", async () => {
  // Measured 2026-11-02: /v1/gettoken and /v1/agent/balance both answer, and
  // the second names the same agent figure. The vendor's own client falls
  // back across them (S0); with one read the card was an error instead.
  const p = await CodarPlugin()
  const u = await withFetch(
    {
      "/v1/gettoken": { status: 500, body: { detail: "boom" } },
      "/v1/agent/balance": { body: { code: 200, message: "Success", data: { username: "user_1", agent_balance: 4000 } } },
      "/v1/daily-sign/status": { body: { code: 200, data: { isSigned: true, retry_after: 60 } } },
      "/api/codar/activities/mine": { body: { code: 200, data: [] } },
    },
    async () => p.auth.usage(auth),
  )
  assert.equal(u.error, undefined, "a card that read the agent figure is not an error card")
  assert.equal(u.balance, "Agent 4000 点 可用")
  assert.equal(u.windows.find((w) => w.name === "点数余额"), undefined, "no wallet: the general figure was not said, and 0 is not it")
  assert.ok(u.windows.find((w) => w.name === "每日签到"), "the check-in row is still drawn")
})

test("both balance reads failing is still the card's error, with its reason", async () => {
  const p = await CodarPlugin()
  const u = await withFetch(
    {
      "/v1/gettoken": { status: 500, body: { detail: "boom" } },
      "/v1/agent/balance": { status: 500, body: { detail: "also boom" } },
    },
    async () => p.auth.usage(auth),
  )
  assert.match(u.error, /boom/, "the vendor's own words for the first read")
  assert.equal(u.windows, undefined, "and nothing is drawn beside it")
})

test("a sign-in the vendor turns away on every read is the card's answer", async () => {
  // A 403 on both balance reads means every road of this account says the same
  // thing, and the card becomes the one line the user can act on. The shape this
  // row used to pin was the *mixed* one: a 403 beside an agent balance the same
  // bearer had just returned, answered as a sign-out card with the figure
  // dropped. That is the expensive side — the vendor's 200 is evidence the
  // sign-in works, and the mirror case (a live first read, a sign-out second)
  // has been answered the other way since 2026-12-22 (2026-12-31 review: two
  // adjacent rows, one body, two answers).
  const p = await CodarPlugin()
  const seen = []
  const real = globalThis.fetch
  globalThis.fetch = async (url) => {
    seen.push(String(url))
    if (String(url).includes("/v1/agent/balance")) return new Response(JSON.stringify({ code: 200, data: { agent_balance: 1 } }), { status: 200 })
    return new Response(JSON.stringify({ code: 403, message: "Forbidden" }), { status: 200 })
  }
  try {
    const u = await p.auth.usage(auth)
    assert.equal(u.error, undefined, "a figure the vendor gave is not hidden by the other read's sign-out")
    assert.match(u.balance, /Agent 1 点/, "the number that arrived is drawn")
    assert.equal(u.signIn, "expired", "and the account's state is still said, without an error line")
    assert.ok(Array.isArray(u.windows), "the card is a card")
    assert.ok(seen.some((u2) => u2.includes("/v1/agent/balance")), "the balance read went out with the batch, not after it")

    // The sign-in mark travels both ways. The mirror order — a live general read
    // with a sign-out on the agent read — used to emit no `signIn` at all while
    // this order marked "expired": one body, two answers (2026-12-31). The figure
    // still arrives, and only the mark is added.
    globalThis.fetch = async (url2) =>
      String(url2).includes("/v1/agent/balance")
        ? new Response(JSON.stringify({ code: 403, message: "Forbidden" }), { status: 200 })
        : new Response(JSON.stringify({ code: 200, data: { token: 300 } }), { status: 200 })
    const mirrored = await p.auth.usage(auth)
    assert.equal(mirrored.error, undefined, "the general figure is not hidden by the other read's sign-out")
    assert.match(mirrored.balance, /300 点/, "the number that arrived is drawn")
    // …and the sign-in mark is *not* set here, on purpose. The general read is the
    // account's own credential: a 401 there is the account's answer, while a 401 on
    // the agent read says the agent token is not usable beside a token the vendor
    // just accepted (the 2026-12-22 reading). The re-review called this the two-
    // readers shape; what it found instead is two different witnesses (2026-12-31).
    assert.equal(mirrored.signIn, undefined, "the other road's 401 does not retire this credential")

    // Both reads turning the account away is still the one-line card.
    globalThis.fetch = async () => new Response(JSON.stringify({ code: 403, message: "Forbidden" }), { status: 200 })
    const both = await p.auth.usage(auth)
    assert.equal(both.signIn, "expired")
    assert.equal(both.error, "登录已过期，请重新登录", "with nothing to draw, the sign-out is the card")
    assert.equal(both.windows, undefined, "no row is drawn beside it")

  } finally {
    globalThis.fetch = real
  }
})

test("a refusal spelled with a small code is a refusal on the activity and status reads too", async () => {
  // pointsOf's code gate was pinned against {code:1}; the activity list and
  // the sign-in status had the same gate and only ever saw 500. A vendor that
  // says no with {code:1} would have had its data drawn as live.
  const p = await CodarPlugin()
  const until = Math.floor(Date.now() / 1000) + 3600
  const u = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 1, agent_token: 0 } },
      "/v1/daily-sign/status": { body: { code: 1, data: { isSigned: false } } },
      "/api/codar/activities/mine": { body: { code: 1, data: [{ free_until: until, remaining_quota: null, model_ids: ["auto"] }] } },
    },
    async () => p.auth.usage(auth),
  )
  assert.equal(u.windows.find((w) => w.name === "每日签到"), undefined, "{code:1} is not a state to draw")
  assert.equal(u.windows.filter((w) => w.name.startsWith("免费模型")).length, 0, "nor a live campaign")
})

test("an HTTP refusal keeps the vendor's own words, not just the status", async () => {
  // request() prefers what the body says over "HTTP 429". Nothing pinned that:
  // the 401 path is answered by signedOut() before the body is read, so a
  // rate limit came out as a bare status code the user cannot act on.
  const p = await CodarPlugin()
  const u = await withFetch(
    { "/v1/gettoken": { status: 429, body: { detail: "quota exceeded for this account" } }, "/v1/agent/balance": { status: 429, body: { detail: "quota exceeded for this account" } } },
    async () => p.auth.usage(auth),
  )
  assert.match(u.error, /quota exceeded for this account/)
})

test("an HTTP 403 is a sign-in to redo, on both the card and the sign-in", async () => {
  // 401 was the only status tested. A vendor that answers 403 (measured on
  // this very account's chat gateway: "API access is restricted") would have
  // left the card showing a bare code and no "sign in again".
  const p = await CodarPlugin()
  const u = await withFetch({ "/v1/gettoken": { status: 403, body: { detail: "Forbidden" } } }, async () => p.auth.usage(auth))
  assert.equal(u.signIn, "expired")
  assert.equal(u.error, "登录已过期，请重新登录")

  const r = await withFetch({ "/v1/daily-sign": { status: 403, body: { detail: "Forbidden" } } }, async () => p.auth.checkin(auth))
  assert.equal(r.outcome, "failed")
  assert.equal(r.message, "登录已过期，请重新登录")
})

test("a model record with no name is named by its id", () => {
  // Two fallbacks guard the name, and neither was pinned: catalogOf's
  // `said || id` and modelOf's `name: m.name || m.id`. Drop either and a
  // vendor record with no display_name becomes a nameless row on the list.
  assert.equal(catalogOf({ data: [{ id: "x" }] })[0].name, "x")
  assert.equal(modelOf({ id: "m" }).name, "m")
})

test("chat.headers finds its provider by the info the listing hands it, too", async () => {
  // The hook reads input.model.providerID ?? input.provider.info.id. Only the
  // first was tested; a listing that handed it the second left the chat
  // request without the sidecar's User-Agent.
  const p = await CodarPlugin()
  const out = { headers: {} }
  await p["chat.headers"]({ provider: { info: { id: "codar" } } }, out)
  assert.equal(out.headers["User-Agent"], "Go-http-client/1.1")
})

test("the sign-in budget keeps room above three requests, and both stay under magpie's", () => {
  // The old assertions were `3 * TIMEOUT <= BUDGET` and `BUDGET < HOST_*`,
  // which a budget shrunk to exactly 3 timeouts still passes — no room for the
  // read after the claim — and which compare the host deadlines only to the
  // plugin's own copy of them. The host deadlines are the literals magpie
  // states: 20s for a usage read, 2 minutes for a check-in.
  const t = testables.timing
  assert.ok(3 * t.TIMEOUT_MS + 1000 <= t.CHECKIN_BUDGET_MS, "the check-in's three reads plus a second to spare")
  assert.ok(t.USAGE_BUDGET_MS > t.TIMEOUT_MS, "the usage reads are not cut short by their own budget")
  assert.ok(t.CHECKIN_BUDGET_MS <= 120 * 1000, "and the plugin's check-in lands before magpie's 2 minutes")
  assert.ok(t.USAGE_BUDGET_MS <= 20 * 1000, "and its usage read before magpie's 20s")
})

test("a protocol this provider cannot carry is not listed as the one it can", () => {
  // The vendor's sidecar schema names three protocols and posts
  // openai_responses to /v1/responses. This plugin's only OpenAI wire is the
  // chat one, so a record that says responses is left out rather than listed
  // as chat — where every request would go out in the wrong shape.
  assert.equal(protocolOf({ protocol: { type: "openai_responses" } }), "openai_responses", "the vendor's own word is kept")
  assert.equal(protocolOf({ protocol: { type: "anthropic_messages" } }), "anthropic_messages")
  assert.equal(protocolOf({}), "openai_chat_completions", "and a record that says nothing is the chat one")
  assert.equal(protocolOf({ protocol: { type: "some_future_wire" } }), "", "a name this plugin has never seen is no wire it can send, not the chat one by default")
  const list = catalogOf({ data: [{ id: "a", protocol: { type: "openai_chat_completions" } }, { id: "b", protocol: { type: "openai_responses" } }, { id: "c", protocol: { type: "anthropic_messages" } }, { id: "d", protocol: { type: "some_future_wire" } }] })
  assert.deepEqual(list.map((m) => m.id), ["a", "c"], "neither a responses model nor a wire we have never seen is served over the chat one")
})

// ---- round 22: the holes the review left, each pinned by a named test ----

test("a second balance endpoint that refuses with a body code is still a refusal", async () => {
  // /v1/gettoken's body-code gate was pinned; the second balance read
  // (agentPointsOf) had the same gate and no test ever answered it with a
  // numeric code other than 200. Read as a balance, a refusal's data would be
  // drawn on the card — {code:500, ...} painting a wallet of 0 over an account
  // that has points, which is the one thing every read here refuses to do.
  await assert.rejects(
    () =>
      withFetch({ "/v1/agent/balance": { body: { code: 500, message: "读取失败", data: { agent_balance: 0 } } } }, () =>
        testables.agentPointsOf(TOKEN, "user_1", { fetchImpl: globalThis.fetch }),
      ),
    /读取失败/,
    "the vendor's own words, not its data",
  )
})

test("a sign-out on the second balance endpoint is the sign-out, not a balance", async () => {
  // {code:401} on /v1/agent/balance is how the vendor says the sign-in is
  // gone. The card must not print its data as a figure.
  await assert.rejects(
    () =>
      withFetch({ "/v1/agent/balance": { body: { code: 401, data: { agent_balance: 9999 } } } }, () =>
        testables.agentPointsOf(TOKEN, "user_1", { fetchImpl: globalThis.fetch }),
      ),
    /登录已过期/,
    "a 401 body code is the sign-in gone",
  )
})

test("the two balances' gains add up, they do not take turns", async () => {
  // The card's credit is the sum of both balances' increases (the check-in's
// contract: the vendor says a claim grants the vendor's words without saying which
  // balance holds it). Each existing test moved one balance at a time, so `+`
  // could quietly become `Math.max` — a reward split across the two pots would
  // be halved.
  let n = 0
  const p = await CodarPlugin()
  const r = await withFetch(
    {
      "/v1/gettoken": () => {
        n += 1
        return new Response(JSON.stringify(n === 1 ? { code: 200, token: 500, agent_token: 3978 } : { code: 200, token: 510, agent_token: 4000 }), { status: 200 })
      },
      "/v1/daily-sign": { body: { code: 200, message: "Success" } },
    },
    async () => p.auth.checkin(auth),
  )
  assert.equal(r.credit, 32, "+10 on the general balance and +22 on the agent one is +32")
})

test("a first balance read that failed means no credit, not the whole balance", async () => {
  // If the read before the claim failed, the gain afterwards is unknown: the
  // card must say nothing rather than report the account's whole balance as
  // this claim's reward. `before?.general ?? 0` did exactly that.
  let n = 0
  const p = await CodarPlugin()
  const r = await withFetch(
    {
      "/v1/gettoken": () => {
        n += 1
        if (n === 1) return new Response(JSON.stringify({ detail: "boom" }), { status: 500 })
        return new Response(JSON.stringify({ code: 200, token: 900, agent_token: 4000 }), { status: 200 })
      },
      "/v1/daily-sign": { body: { code: 200, message: "Success" } },
    },
    async () => p.auth.checkin(auth),
  )
  assert.equal(r.outcome, "claimed")
  // an unknown baseline is no reward at all: the field is left out rather
  // than stated as 0, which would say the claim gained nothing
  assert.equal(r.credit, undefined, "an unknown baseline states no credit")
})

test("--check says which models the vendor added and which it dropped", async () => {
  // --check's whole job is noticing a vendor that added or removed a model,
  // and only the `changed:` line was ever exercised. With `added:` or
  // `removed:` dropped the run printed nothing and exited 0 over a file that
  // no longer matched the vendor.
  const one = { id: "kept", display_name: "K", context_window: 1 }
  const two = { id: "brand-new", display_name: "N", context_window: 1 }
  const rows = await recordsOf({ code: 200, data: [one] })
  const added = await genRun({ body: { code: 200, data: [one, two] }, seeded: render(sortRows(rows)), argv: ["--check"] })
  assert.equal(added.exit, 1, "a model the vendor added is out of date")
  assert.ok(added.logs.some((l) => l.includes("added:   brand-new")), `the added record is named: ${JSON.stringify(added.logs)}`)
  const gone = { id: "gone", display_name: "G", context_window: 1 }
  const removed = await genRun({ body: { code: 200, data: [one] }, seeded: render(sortRows(await recordsOf({ code: 200, data: [one, gone] }))), argv: ["--check"] })
  assert.equal(removed.exit, 1, "a model the vendor dropped is out of date")
  assert.ok(removed.logs.some((l) => l.includes("removed: gone")), `the dropped record is named: ${JSON.stringify(removed.logs)}`)
})

test("a vendor refusing with HTTP 500 is a read failure, not an empty catalog", async () => {
  // The generator checked res.ok; nothing pinned it. Without that line a 500
  // whose body still carried a `data` array would be written out as the
  // vendor's catalog — committing a failed read as the fallback everyone gets.
  const body = { code: 500, data: [{ id: "ghost", display_name: "Ghost", context_window: 1 }] }
  const { mkdtempSync, readFileSync } = await import("node:fs")
  const root = mkdtempSync(join(tmpdir(), "codar-gen-"))
  writeFileSync(join(root, "config.json"), JSON.stringify({ provider: { speedai: { token: mkToken({ username: "u", exp: Math.floor(Date.now() / 1000) + 3600 }) } } }))
  const logs = []
  try {
    const exit = await main({
      argv: ["node", "scripts/catalog.mjs"],
      env: { CODAR_HOME: root },
      out: join(root, "catalog.mjs"),
      fetchImpl: async () => new Response(JSON.stringify(body), { status: 500, headers: { "Content-Type": "application/json" } }),
      log: { log: (m) => logs.push(String(m)), error: (m) => logs.push(String(m)) },
    })
    assert.equal(exit, 2, "an HTTP refusal is a read failure")
    assert.ok(logs.some((l) => l.includes("HTTP 500")), `and it says so: ${JSON.stringify(logs)}`)
    assert.throws(() => readFileSync(join(root, "catalog.mjs")), "nothing was written")
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("a message cut to fit ends on a character, not on half of one", async () => {
  // A string shown on a card — a model's name, a message — is cut by the
  // character, not by the UTF-16 unit. Only names went through the code-point
  // cut; a message was clipped with .slice(0, 400), so a vendor sentence full
  // of emoji ended in a lone surrogate the host reads as U+FFFD.
  const p = await CodarPlugin()
  const long = "a" + "😀".repeat(300)
  const r = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
      "/v1/daily-sign": { body: { code: 200, message: long } },
    },
    async () => p.auth.checkin(auth),
  )
  assert.ok([...r.message].length <= 400, "no longer than the card reads, counted in characters")
  assert.doesNotMatch(r.message, /[\uD800-\uDBFF]$/, "and never ends on a lone high surrogate")
  assert.doesNotMatch(r.message, /^[\uDC00-\uDFFF]/, "nor starts on a lone low one")
})

test("a name that is all emoji is cut on a character too", () => {
  // cleanText's cut is the same rule, measured on the character count rather
  // than the UTF-16 length: 120 code points of emoji are 240 UTF-16 units.
  const name = cleanText("😀".repeat(200))
  assert.equal([...name].length, 120)
  assert.doesNotMatch(name, /[\uD800-\uDBFF]$/)
})

test("a name that is many code points is cut on a code point", () => {
  // cleanText's cut is the same rule scrub got: measured in code points, not
  // UTF-16 units. A name of astral characters is where the two differ — 130
  // code points are 260 UTF-16 units, and the old slice(0, 120) would have
  // kept 60 characters and clipped the 60th in half.
  const name = cleanText("😀".repeat(130))
  assert.equal([...name].length, 120, "120 characters, not 60")
  assert.doesNotMatch(name, /[\uD800-\uDBFF]$/, "and not half of one")
})

test("the first balance read's agent figure wins over the second one", async () => {
  // The vendor's own client merges them as `gettoken's agentPoints ?? the
  // second read` (app.asar's S0). Reading the second one over the top would
  // report a figure the vendor's first answer already contradicted.
  const p = await CodarPlugin()
  const u = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 4000 } },
      "/v1/agent/balance": { body: { code: 200, data: { username: "user_1", agent_balance: 9999 } } },
      "/v1/daily-sign/status": { body: { code: 200, data: { isSigned: true, retry_after: 60 } } },
      "/api/codar/activities/mine": { body: { code: 200, data: [] } },
    },
    async () => p.auth.usage(auth),
  )
  assert.equal(u.balance, "500 点 · Agent 4000 点 可用", "the first read's figure, as the vendor's client merges them")
})

test("cut reads only the first 2n units of a vendor's string", () => {
  // A vendor sentence is cut to 120/400 characters, but the walk used to
  // flatten the whole string into an array first: 32 MB of text cost ~1 s
  // and ~350 MB of heap, in a host every plugin shares. n code points take
  // at most 2n UTF-16 units, so nothing the answer keeps is past 2n.
  const big = Buffer.alloc(16 * 1024 * 1024, 0x61).toString("latin1")
  const t = process.hrtime.bigint()
  const out = cut(big, 400)
  const ms = Number(process.hrtime.bigint() - t) / 1e6
  assert.equal(out.length, 400, "still 400 characters")
  // a generous ceiling on purpose: this rejects a walk that reads the tail
  // (which takes seconds at 16 MB), not a slow machine (2026-12-05)
  assert.ok(ms < 3000, `16 MB took ${ms.toFixed(1)} ms; the walk should not touch the tail of the string`)
})

test("a character straddling the 2n boundary is not cut in half", () => {
  // The early slice can end inside a surrogate pair; that lone surrogate is
  // always the code point after the n taken, so it never reaches the answer.
  for (const s of ["a" + "😀".repeat(6), "😀".repeat(6) + "b", "ab😀cd", "x😀y😀z"]) {
    const byChar = [...s]
    for (let k = 0; k <= byChar.length + 1; k++) {
      const out = cut(s, k)
      assert.equal(out, byChar.slice(0, k).join(""), `${JSON.stringify(s)} cut to ${k} is the same as the code-point cut`)
      assert.doesNotMatch(out, /[\uD800-\uDBFF]$/, `${k}: no lone high surrogate`)
      assert.doesNotMatch(out, /^[\uDC00-\uDFFF]/, `${k}: no lone low surrogate`)
    }
  }
})

test("catalogOf stops looking after MAX_MODELS records, kept or not", () => {
  // The cap was on records kept; a list whose every record is unusable — a
  // shape the vendor could send by accident — was walked to the end, entry
  // by entry. The counter reads each element through a getter to show where
  // the walk stopped.
  const junk = []
  let reads = 0
  for (let i = 0; i < MAX_MODELS * 3; i++) {
    Object.defineProperty(junk, i, { get() { reads++; return null }, enumerable: true, configurable: true })
  }
  assert.equal(junk.length, MAX_MODELS * 3)
  assert.equal(catalogOf({ data: junk }), null, "nothing usable is still a fallback, not an empty catalog")
  assert.ok(reads <= MAX_MODELS + 1, `examined ${reads} of ${MAX_MODELS * 3} records; the scan stops at MAX_MODELS`)
})

test("a vendor code that is an object does not throw out of the hooks", () => {
  // Number({toString: 1}) calls the field and throws (it is not a function),
  // so {"code":{"toString":1}} — plain JSON a server can send — took the
  // usage hook, the check-in and the activity filter down with it. numOf
  // answers NaN, which every caller already reads as "no code stated".
  const odd = { toString: 1 }
  return (async () => {
    const p = await CodarPlugin()
    const u = await withFetch(
      {
        "/v1/gettoken": { body: { code: odd, token: 500, agent_token: null } },
        "/v1/agent/balance": { body: { code: odd, data: { agent_balance: 3 } } },
        "/v1/daily-sign/status": { body: { code: odd, data: { isSigned: true } } },
        "/api/codar/activities/mine": {
          body: {
            code: odd,
            data: [{ status: "active", name: "免费", model_ids: ["a"], free_until: Math.floor(Date.now() / 1000) + 3600, remaining_quota: null }],
          },
        },
      },
      async () => p.auth.usage(auth),
    )
    assert.equal(u.error, undefined, "the card still builds")
    assert.match(u.balance, /^500 点/, "the balance is read, not lost to the object")
    assert.match(u.balance, /Agent 3 点/, "and so is the second endpoint's, which speaks only through an object code")
    assert.ok(u.windows.some((w) => w.name.startsWith("免费模型")), "the activity is drawn, not dropped")
    assert.match(u.windows.find((w) => w.name === "每日签到").display, /今天已领/, "and the sign state is read past its object code")
    const r = await withFetch({ "/v1/daily-sign": { body: { code: odd } } }, async () => p.auth.checkin(auth))
    assert.equal(r.outcome, "failed", "an unreadable code is neither a throw nor a claim: nothing said the day was taken")
    assert.match(r.message, /签到失败/, "and the card names it as a failure")
  })()
})

test("a business code is read the way the vendor's client reads one", async () => {
  // app.asar's ft reads a business code as Number(e.code), so null and the
  // empty string are 0, true is 1, [] is 0 and [400] is 400 — every one of
  // them a finite code that is not 200, and so a refusal. numOf reads a
  // boolean, an array, null and "" as "no code", and {code: [], token: 500}
  // came out as a balance of 500: the card drew a figure the vendor refused
  // to state.
  assert.equal(codeOf([]), 0, "an empty array is the 0 Number() reads")
  assert.equal(codeOf([400]), 400, "a one-element array is its element")
  assert.equal(codeOf(""), 0, "an empty string is 0")
  assert.equal(codeOf(null), 0, "null is 0")
  assert.equal(codeOf(true), 1, "true is 1")
  assert.ok(Number.isNaN(codeOf({})), "an object is still no code: nothing is called on it")
  const p = await CodarPlugin()
  for (const bad of [[], [400], true, "", null]) {
    const u = await withFetch(
      {
        "/v1/gettoken": { body: { code: bad, token: 500 } },
        "/v1/daily-sign/status": { body: { code: 200, data: { isSigned: true } } },
        "/api/codar/activities/mine": { body: { code: 200, data: [] } },
      },
      async () => p.auth.usage(auth),
    )
    assert.ok(u.error, `${JSON.stringify(bad)} is a refusal, not a balance of 500`)
    assert.equal(u.windows, undefined, "and no card is drawn from it")
  }
  assert.equal(catalogOf({ code: [], data: [{ id: "x" }] }), null, "a catalog read refuses the same way")
  assert.equal(catalogOf({ code: [400], data: [{ id: "x" }] }), null, "and so does a one-element code")
  const r = await withFetch(
    { "/v1/daily-sign": { body: { code: [], message: "24小时内仅可领取一次", data: { retry_after: 60 } } } },
    async () => p.auth.checkin(auth),
  )
  assert.equal(r.outcome, "failed", "a code the client reads as 0 is not the day's 400, whatever the words")
})

test("a credential echoed without its eyJ head, or as its signature alone, is cut", () => {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url")
  const header = b64({ alg: "HS256", typ: "JWT" })
  const payload = b64({ username: "user_1", exp: 1900000000 })
  const sig = "Kq3zX9bLmN2pR7tY4vW1cD8fG5hJ0kQ6sA9eU2iO7pZ"
  const jwt = `${header}.${payload}.${sig}`
  for (const echo of [jwt, jwt.slice(1), jwt.slice(4), sig, `${header}.${payload}`]) {
    // The headless echo cuts as two spans (the headless JWT shape, then the
    // lone signature), which removes more than one — assert the credential is
    // gone, not that the surrounding prose was cut in exactly one place.
    const out = scrubLine(`bad key ${echo}`, "")
    assert.ok(out.startsWith("bad key ") && /…/.test(out), `${echo.slice(0, 12)}… is cut`)
    assert.ok(!out.includes("eyJhbGci") && !out.includes(sig), `${echo.slice(0, 12)}… leaves no credential behind: ${out}`)
  }
  // shapes that only look like one are left alone
  for (const text of [
    "model deepseek-v4.1-flash is not available",
    "see https://api.speedai.com/v1/codar/models for details",
    "contact support@speedai.example.com please",
    "cannot read ~/.codar/config.json",
    "sha256 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
    "the quota_exceeded_for_this_account_and_model_please_upgrade_plan error",
  ]) {
    assert.equal(scrubLine(text, ""), text, "not a credential")
  }
})

test("the sign-in's failure text says ~ instead of this machine's home", () => {
  // The dialog can end up in a screenshot or an issue; the home directory
  // carries the account name.
  const absent = join(homedir(), ".codar", "codar-plugin-test-absent.json")
  const r = appToken(absent)
  assert.match(r.error, /没找到/)
  assert.ok(!r.error.includes(homedir()), `no home directory in the message: ${r.error}`)
  assert.ok(r.error.includes("~"), "but the file is still pointed at")
  // shownPath keeps the platform's own separator, as the path it shortens
  // does — the expected value is built the same way instead of being written
  // with "/", which is only this suite's platform's (Windows says ~\.codar\…).
  assert.equal(shownPath(absent), `~${sep}${join(".codar", "codar-plugin-test-absent.json")}`)
  // a path the user chose (CODAR_HOME, a temp dir) is said as it is
  assert.equal(shownPath("/tmp/codar-x/config.json"), "/tmp/codar-x/config.json")
})

test("CODAR_HOME is used as the app uses it, whitespace and all", () => {
  // `codar config path` with CODAR_HOME="  /tmp/x  " answers
  // "  /tmp/x  /config.json" (measured against the installed app): the
  // sidecar does not trim, so a plugin that trimmed would read a file the
  // app never wrote.
  const had = process.env.CODAR_HOME
  process.env.CODAR_HOME = "  /tmp/codar-home-probe  "
  try {
    assert.equal(configPath(), join("  /tmp/codar-home-probe  ", "config.json"))
  } finally {
    if (had === undefined) delete process.env.CODAR_HOME
    else process.env.CODAR_HOME = had
  }
})

test("a vendor answer past the cap is refused while it is read", async () => {
  const big = new Response("x".repeat(MAX_ANSWER_BYTES + 1))
  await assert.rejects(() => readAnswer(big), /超过 8 MB/)
})

test("an answer split into chunks is decoded whole, even inside a character", async () => {
  // chunk boundaries fall anywhere; decoding each chunk on its own would
  // turn a character split across two into U+FFFD
  const bytes = new TextEncoder().encode("点数 ok")
  const split = new ReadableStream({
    start(c) {
      c.enqueue(bytes.slice(0, 1))
      c.enqueue(bytes.slice(1, 2))
      c.enqueue(bytes.slice(2))
      c.close()
    },
  })
  const { text } = await readAnswer(new Response(split))
  assert.equal(text, "点数 ok")
})

test("a multi-megabyte vendor sentence does not throw or stall the cleaners", () => {
  // scrubLine and cleanText run global regexes, and V8's engine recurses
  // while matching them: a 8 MB run of "eyJ"+"a " (or one long word, or a
  // bare signature) threw RangeError "Maximum call stack size exceeded" out
  // of the usage hook, and an 8 MB name of newlines took 2.5 s to fold — in
  // a host every plugin shares. Both clean only their first MAX_SCRUB_CHARS
  // characters now; nothing past them could reach a card or a log line.
  // The budget is the stopwatch, so it is generous. It used to be 500 ms,
  // which a machine at load average 240 failed on a run where nothing was
  // wrong (2026-12-04): the cleaners had become much faster than the stall
  // they guard against, and what was left was a timing assertion with no
  // margin. Three seconds still catches the stall — the shapes below include
  // one at four times the cap, which the pre-fix code walked in ten — and no
  // healthy run comes near it.
  const BUDGET = 3000
  const shapes = {
    "one long word": "a".repeat(MAX_ANSWER_BYTES),
    "one long word at four times the cap": "a".repeat(MAX_ANSWER_BYTES * 4),
    "eyJ and spaces": "eyJ" + "a ".repeat(MAX_ANSWER_BYTES / 2),
    "a bare signature": "Kq3zX9bLmN2pR7tY4vW1cD8fG5hJ0kQ6sA9eU2iO7pZ" + "a".repeat(MAX_ANSWER_BYTES),
    "newlines": "a\n".repeat(MAX_ANSWER_BYTES / 2),
    "newlines at four times the cap": "a\n".repeat(MAX_ANSWER_BYTES * 2),
    "control characters": "​".repeat(MAX_ANSWER_BYTES / 2),
  }
  for (const [label, text] of Object.entries(shapes)) {
    const t = process.hrtime.bigint()
    const line = scrubLine(text, "")
    const clean = cleanText(text)
    const ms = Number(process.hrtime.bigint() - t) / 1e6
    assert.equal(typeof line, "string", `${label}: scrubLine answers`)
    assert.ok(clean.length <= 120, `${label}: cleanText is still a card line`)
    assert.ok(ms < BUDGET, `${label}: ${MAX_ANSWER_BYTES} bytes took ${ms.toFixed(0)} ms`)
  }
  // The key's shape scans run the same global regexes (stripLog's class
  // replace, credentialish's run match): a multi-megabyte vendor id that
  // reaches an activity or a model name stalled a hook for seconds. They read
  // a card-sized prefix too; a contiguous copy is still cut from the whole
  // string by cutKey.
  const huge = { "one long word": "a".repeat(MAX_ANSWER_BYTES), "newlines": "a\n".repeat(MAX_ANSWER_BYTES / 2) }
  for (const [label, text] of Object.entries(huge)) {
    const t = process.hrtime.bigint()
    const echoed = echoesKey(text, TOKEN)
    const listed = echoesIn([text], TOKEN)
    const ms = Number(process.hrtime.bigint() - t) / 1e6
    assert.equal(echoed, false, `${label}: a field without the key's runs is not a hit`)
    assert.equal(listed, false, `${label}: and neither is the list's answer`)
    assert.ok(ms < BUDGET, `${label}: the key scan took ${ms.toFixed(0)} ms`)
  }
  // The fold cut asks the same question of the whole string (strippedHas):
  // with a JWT-shaped key and a body of letter/newline pairs, the two global
  // replacements over 4 MB took over a second inside a hook.
  const foldedKey = "eyJ" + "a".repeat(140)
  const foldText = "e" + "a\n".repeat(MAX_ANSWER_BYTES / 2)
  const ft = process.hrtime.bigint()
  const folded = scrubLine(foldText, foldedKey)
  const fms = Number(process.hrtime.bigint() - ft) / 1e6
  assert.ok(folded.length <= MAX_SCRUB_CHARS, "the fold cut still answers a card line")
  assert.ok(fms < BUDGET, `the folded-key cut took ${fms.toFixed(0)} ms`)
})

test("the echo memo's key encodes each field, so a field holding the separator is not the list", () => {
  // A digest built by joining the fields with one byte let a field
  // that carries that byte spell the same digest as two fields: a
  // poisoned answer then answered a clean question. Each element is
  // written with its own length here, so the two are not one key
  // (2026-12-21 review).
  const { echoesIn, echoesMemoHits } = testables
  const k = "secretkeyforechomemopair"
  echoesIn(["abcde\0fghij"], k) // poison the memo with a field that holds the separator
  const before = echoesMemoHits()
  assert.equal(echoesIn(["abcde", "fghij"], k), false, "the clean pair does not inherit the poisoned answer")
  assert.equal(echoesMemoHits(), before, "and it did not reuse that digest as a hit")
})

test("the echo memo answers by content, not by the last call", () => {
  // echoesIn caches by a digest of the key and the fields. A cached "clean"
  // must not answer for a list whose content changed, and a different key
  // must not reuse it (2026-12-21 review).
  const { echoesMemoHits } = testables
  const names = ["alpha", "beta"]
  assert.equal(echoesIn(names, TOKEN), false, "two ordinary names are clean")
  const before = echoesMemoHits()
  assert.equal(echoesIn(["alpha", "beta"], TOKEN), false, "the cached answer is the same question")
  assert.equal(echoesMemoHits(), before + 1, "the memo answered it: same question, same digest")
  names[1] = TOKEN
  assert.equal(echoesIn(names, TOKEN), true, "a name that changed after the cached answer was not rescanned")
  assert.equal(echoesIn(["alpha", TOKEN], TOKEN), true, "and the new content answers on its own")
})

test("the generator refuses a vendor answer past the plugin's own cap", async () => {
  // The plugin reads a body through a stream and gives up past
  // MAX_ANSWER_BYTES (index.mjs's readAnswer). The generator read it with
  // res.json(), which holds the whole answer first, whatever its size — the
  // same shape the plugin had before. It goes through the plugin's reader now.
  const body = '{"data":[{"id":"x","display_name":"' + "a".repeat(MAX_ANSWER_BYTES) + '"}]}'
  const { exit, logs, after } = await genRun({ body })
  assert.equal(exit, 2, "a read that could not finish is exit 2, not 'out of date'")
  // the terminal is English like the project's other prose (the card keeps the
  // Chinese wording; the generator restates the one message it inherits)
  assert.ok(logs.some((l) => l.includes("larger than the plugin's 8 MB cap")), `and it says why: ${JSON.stringify(logs)}`)
  assert.equal(after, null, "nothing was written")
})

test("the generator reads the app's file where the plugin does, whitespace and all", () => {
  // Both readers take CODAR_HOME as the app's sidecar does: verbatim, with an
  // empty value meaning "not set". A trim on one side would point the two at
  // different files — the generator would say "sign in again" about a config
  // the plugin had just read fine, or the other way round.
  const had = process.env.CODAR_HOME
  try {
    for (const v of ["  /tmp/codar-gen-probe  ", "/tmp/codar-gen-plain", ""]) {
      process.env.CODAR_HOME = v
      assert.equal(configPathOf(process.env), configPath(), `${JSON.stringify(v)}: one path for both readers`)
    }
  } finally {
    if (had === undefined) delete process.env.CODAR_HOME
    else process.env.CODAR_HOME = had
  }
  assert.equal(configPathOf({ CODAR_HOME: "  /tmp/x  " }), join("  /tmp/x  ", "config.json"), "verbatim, as the sidecar answers it")
  assert.equal(configPathOf({ CODAR_HOME: "   " }), join("   ", "config.json"), "whitespace is a value, as it is to the app")
  assert.equal(configPathOf({}), join(homedir(), ".codar", "config.json"), "an empty value is 'not set'")
})

// ---- the readers the balances sit on, pinned directly ---------------------

test("balanceOf reads a balance the way the vendor client does, and nothing it would not", () => {
  // Three readers used to carry the whole balance path with no test of their
  // own: every suite that reached them went through a vendor answer already
  // shaped to fit, so the edges below were only reachable by writing the
  // answer that would expose them. A balance is what numOf read — a number or
  // a string that says one — and non-negative and finite. Each refusal here
  // is a value routing would otherwise read as the account's money.
  assert.equal(balanceOf(5), 5)
  assert.equal(balanceOf(0), 0, "a real 0 is a balance, not 'not stated'")
  assert.equal(balanceOf("12"), 12, "the vendor writes some numbers as strings (see numOf)")
  assert.equal(balanceOf(" 12 "), 12, "and its strings come padded")
  assert.equal(balanceOf(-5), null, "a negative is not a balance: the host clamps a wallet to 0")
  assert.equal(balanceOf(-0), -0, "negative zero is still zero")
  assert.equal(balanceOf("NaN"), null, "Number('NaN') is NaN")
  assert.equal(balanceOf(""), null)
  assert.equal(balanceOf("   "), null, "a blank string says nothing")
  assert.equal(balanceOf("no points"), null)
  assert.equal(balanceOf(NaN), null)
  assert.equal(balanceOf(Infinity), null)
  assert.equal(balanceOf(-Infinity), null)
  for (const notANumber of [true, false, null, undefined, [], [5], {}, { valueOf: () => 5 }]) {
    // numOf reads numbers and non-blank strings only, so a JSON body's other
    // types never reach Number(): Number([]) is 0 and an object's valueOf is
    // its own answer. Each of these read as a balance would be a made-up one.
    assert.equal(balanceOf(notANumber), null, `${JSON.stringify(notANumber) ?? String(notANumber)} is not a balance`)
  }
})

test("pickOf walks the names in order and stops at the first that says a balance", () => {
  // The vendor client tries its names in turn (app.asar's Dn). Order is the
  // contract: a name that reads as nothing must not shadow a later one, and a
  // name that reads as 0 is an answer — the walk stops there, it does not look
  // for a bigger number behind it. Reading `token` first and falling through
  // on 0 would report an empty account as funded.
  assert.equal(pickOf({ points: 5, token: 3 }, ["token", "points"]), 3, "the first name that reads, not the largest")
  assert.equal(pickOf({ token: -1, points: 5 }, ["token", "points"]), 5, "a name that is not a balance falls through")
  assert.equal(pickOf({ token: "no points", balance: 7 }, ["token", "balance"]), 7, "as does one that is not a number")
  assert.equal(pickOf({ token: 0, points: 5 }, ["token", "points"]), 0, "but a real 0 is an answer, and the walk stops")
  assert.equal(pickOf({}, ["token", "points"]), null, "no name present is no balance")
  assert.equal(pickOf({ token: 3 }, []), null, "and no name asked for is none either")
  assert.equal(pickOf(null, ["token"]), null, "a body of null is no balance, not a throw")
  assert.equal(pickOf(undefined, ["token"]), null)
})

test("unwrapped takes data only when it is an object, and the body itself otherwise", () => {
  // app.asar's Gt: the live points body is flat, and a wrapped one is what
  // that client prefers if the vendor starts sending it. `data` that is a
  // string, a number or null is not a wrapper — unwrapping it would hand the
  // readers a scalar to look names up in, and the balance read would answer
  // "no balance" over a body that plainly has one.
  const wrapped = { code: 200, data: { token: 7, agent_token: 3 } }
  assert.equal(unwrapped(wrapped), wrapped.data, "an object data is unwrapped")
  const flat = { code: 200, token: 7 }
  assert.equal(unwrapped(flat), flat, "a flat body is its own answer")
  const nulled = { code: 200, data: null }
  assert.equal(unwrapped(nulled), nulled, "a null data is not a wrapper")
  const texty = { code: 200, data: "ok" }
  assert.equal(unwrapped(texty), texty, "nor is a string")
  const numbered = { code: 200, data: 0 }
  assert.equal(unwrapped(numbered), numbered, "nor a number")
  assert.equal(unwrapped(null), null, "and no body at all has nothing to unwrap")
})

test("the magic keys are exactly the names a model map is not allowed to carry", () => {
  // noMagicKeys and scripts/catalog.mjs both import this set, so the ids the
  // runtime drops and the ids a regeneration drops stay one list: a record
  // named `__proto__` never reaches magpie as a model (the host's
  // `out.models[key] = …` would set a prototype), and one written into the
  // fallback would be an id the live path would never serve. The set is small
  // and named for a reason — pin it, so it cannot quietly grow a name a real
  // model would have.
  assert.deepEqual([...magicKeys].sort(), ["__proto__", "constructor", "prototype"])
  assert.equal(magicKeys.has("name"), false, "a name a model could carry is not one of them")
})

test("the auth hook carries a loader, and it hands the request the account's key", async () => {
  // The repo's rule for a provider served through config: an auth hook of
  // { provider, loader, methods }. magpie falls back to the stored key
  // without one, but OpenCode's own entry points read the loader; an account
  // with no usable key answers {} rather than a made-up one.
  const p = await CodarPlugin()
  // The loader answers the base a request goes under beside the key: the
  // provider's address as it is written down, "/v1" included. An OpenAI
  // client joins "/chat/completions" onto it and an Anthropic one takes "/v1"
  // off the request path and joins "/messages", so the bare gateway is what
  // both arrive at ".../v1/..." from; with the bare base here the OpenAI
  // client asked the gateway at "/chat/completions", which nginx answers with
  // a 405 page (issue #3, measured 2026-11-16). It also answers a fetch: the
  // host runs a loader's fetch in place of its own (host.js's
  // `typeof o.fetch === "function" ? o.fetch : fetch`), which is what puts a
  // chat request on the plugin's own transport instead of Bun's.
  const first = await p.auth.loader(async () => auth())
  assert.equal(first.apiKey, TOKEN)
  assert.equal(first.baseURL, "https://api.claw.speedai.com/v1", "the address a request's /v1 is joined under")
  // magpie joins under this base with its own "/v1" taken off the path
  // (plugins.go's pluginFetch), so no client asks "/v1/v1/...". The join is
  // pinned here as magpie does it, so a base that loses its "/v1" fails for
  // both protocols rather than only the one the host happens to be asked for.
  const under = (rest) => new URL(first.baseURL.replace(/\/+$/, "") + (rest.startsWith("/v1/") ? rest.slice(3) : rest)).href
  assert.equal(under("/v1/chat/completions"), "https://api.claw.speedai.com/v1/chat/completions")
  assert.equal(under("/v1/messages"), "https://api.claw.speedai.com/v1/messages")
  assert.equal(typeof first.fetch, "function", "the loader answers a fetch the host can use")
  const withProxy = await CodarPlugin()
  await withProxy.config({ provider: { codar: { api: "https://proxy.example/v1" } } })
  const second = await withProxy.auth.loader(async () => auth())
  assert.equal(second.apiKey, TOKEN)
  assert.equal(second.baseURL, "https://proxy.example/v1", "the user's own base, as it was written")
  assert.equal(typeof second.fetch, "function", "a user's own base keeps the same transport")
  assert.deepEqual(await p.auth.loader(async () => ({ type: "api", key: "  " })), {}, "no key, no credential")
  assert.deepEqual(await p.auth.loader(async () => undefined), {}, "and no auth at all is the same")

  // Two owners of one model's address, and the row that says they disagree.
  // A person who points one model at a relay of their own: `apiBase` — the road
  // this package runs on — honours that row. The loader states the provider's
  // base once, for every model, and index.mjs cites the host's order as putting
  // that ahead of the model's. Whether the current host really does cannot be
  // re-read here: there is no `assets/kernel.js` in the installed app
  // (2026-12-31 review). So this pins both halves *as measured* — neither road
  // changed under the last round's `dropOwnAddress` fix, and if a future host
  // reading makes the pair agree, the assert below is where the file learns it.
  const relay = "https://person-relay.test/v1"
  const strayId = CATALOG[0].id
  const oursRow = modelOf(CATALOG.find((m) => m.id === strayId), "https://api.claw.speedai.com/v1")
  const relayCfg = { provider: { codar: { id: "codar", api: "https://api.claw.speedai.com/v1", models: {} } } }
  relayCfg.provider.codar.models[strayId] = { ...hostRow(strayId, oursRow, {}), api: { url: relay } }
  await withFetch({ "/v1/codar/models": () => vendorList([vendorRecord(strayId)]) }, async () => withProxy.config(relayCfg))
  assert.equal(relayCfg.provider.codar.models[strayId].api.url, relay, "a hand-written model address is kept")
  assert.equal(
    apiBase(relayCfg.provider.codar, strayId),
    "https://person-relay.test/v1",
    "apiBase reads the row the person wrote, ahead of the provider",
  )
  const loadedRelay = await withProxy.auth.loader(async () => auth())
  assert.equal(loadedRelay.baseURL, "https://api.claw.speedai.com/v1", "the loader still answers the provider's base")
  assert.notEqual(
    loadedRelay.baseURL,
    apiBase(relayCfg.provider.codar, strayId),
    "the two roads disagree on this row: measured, not claimed correct",
  )

  // The fetch the loader answers is handed to the host and used in place of
  // its own: with the native chat transport off (the null at the top of this
  // file), it has to reach the host's fetch — a loader fetch that failed
  // without the proxy would take every conversation down with it.
  const answered = await withFetch({ "/v1/chat/completions": { body: { via: "fetch" } } }, async (calls) => {
    const res = await first.fetch("https://api.claw.speedai.com/v1/chat/completions", { method: "POST", body: "{}" })
    assert.equal(calls.length, 1, "the host's fetch did not carry it")
    assert.equal(calls[0].url, "https://api.claw.speedai.com/v1/chat/completions")
    return res.json()
  })
  assert.deepEqual(answered, { via: "fetch" })
})

// ---- round 25: the holes the five-way review left, each pinned by a test ----

test("a refusal that words itself in an object detail is still read", () => {
  // The gateway answers a refused request with
  // {"detail":{"code":"account_restricted","message":"API access is restricted…"}}.
  // saidBy read `detail` only as a string, so the vendor's own words were
  // dropped and the card showed a bare "HTTP 403" over a refusal that had
  // said exactly what was wrong.
  const body = { detail: { code: "account_restricted", message: "API access is restricted. Please contact support." } }
  assert.equal(saidBy(body), "API access is restricted. Please contact support.")
  assert.equal(errorCodeOf(body), "account_restricted", "and the business code is read out of the same object")
  assert.equal(saidBy({ data: { detail: { msg: "系统繁忙" } } }), "系统繁忙", "under data too")
  assert.equal(saidBy({ detail: "Not authenticated" }), "Not authenticated", "a string detail is unchanged")
  assert.equal(errorCodeOf({ code: "quota_exceeded" }), "quota_exceeded", "a word code is kept as it is")
  assert.equal(errorCodeOf({ code: 500 }), "", "a numeric code is not a business word")
})

test("a restriction wrapped beside an inner 401 stays a restriction on the card", async () => {
  // The balance endpoints may answer the outer layer's success word with the
  // account restriction on the envelope and the token's own 401 under `data`
  // (measured on the gateway's rewrites: the two refusals can sit at either
  // depth). The refusal walk takes the first refusal node it meets — the
  // 401 — and the readers then said 「登录已过期」 and marked the account
  // signed out: re-logging cannot fix a restricted account, and the fix they
  // were sent to do was the wrong one. The chain's restriction now speaks
  // first, as the check-in path already reads it.
  const p = await CodarPlugin()
  for (const outer of [
    { code: "account_restricted", message: "API access is restricted. Please contact support." },
    { code: 200, message: "This login credential is restricted to Codar. Use an API key for other clients. (client_not_supported)" },
  ]) {
    const body = { ...outer, data: { code: 401, message: "Token has expired" } }
    const u = await withFetch(
      {
        "/v1/gettoken": { body },
        "/v1/agent/balance": { body },
        "/v1/daily-sign/status": { body: { code: 200, data: { isSigned: true } } },
        "/api/codar/activities/mine": { body: { code: 200, data: [] } },
      },
      async () => p.auth.usage(auth),
    )
    assert.equal(u.signIn ?? "", "", "the account is not marked expired")
    assert.match(u.error ?? "", /受限|客户端使用|API key|support/, `the card names the refusal: ${JSON.stringify(outer).slice(0, 60)}`)
    assert.ok(!/登录已过期/.test(u.error ?? ""), "no re-login sentence for a refusal re-login cannot fix")
  }
})

test("account_restricted is not read as a sign-in that lapsed", async () => {
  // A 403 whose body says account_restricted is a refusal about the account,
  // not its token: telling the user to sign in again sends them to a fix that
  // cannot work. The check-in and the card both say what the vendor said.
  const refusal = () => new Response(JSON.stringify({ detail: { code: "account_restricted", message: "API access is restricted." } }), { status: 403, headers: { "Content-Type": "application/json" } })
  const p = await CodarPlugin()
  const r = await withFetch({ "/v1/daily-sign": refusal, "/v1/gettoken": refusal }, async () => p.auth.checkin(auth))
  assert.equal(r.outcome, "failed")
  assert.match(r.message, /account_restricted/, "the card names the restriction, not a lapsed sign-in")
  assert.doesNotMatch(r.message, /重新登录/)

  const u = await withFetch({ "/v1/gettoken": refusal, "/v1/agent/balance": refusal, "/v1/daily-sign/status": refusal, "/api/codar/activities/mine": refusal }, async () => p.auth.usage(auth))
  assert.match(u.error, /account_restricted/)
  assert.notEqual(u.signIn, "expired", "the account is not marked as signed out over a restriction")
})

test("a 401 with success:false still asks for a sign-in, not the vendor's words", async () => {
  // The order the flags are read in matters: {code:401, success:false} is an
  // expired sign-in carrying the refusal flag the activity API uses, and
// reading success:false first put the vendor's the vendor's words sentence on the
  // card instead of "sign in again".
  const p = await CodarPlugin()
  const r = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
      "/v1/daily-sign": { body: { code: 401, success: false, message: "24小时内仅可领取一次" } },
    },
    async () => p.auth.checkin(auth),
  )
  assert.equal(r.outcome, "failed")
  assert.match(r.message, /重新登录/)
})

test("the \"already claimed\" wording needs the whole claim, not just the window", () => {
  // `24h` alone is not the phrase: a maintenance notice ("scheduled to resume in 24 hours")
  // says 24 hours about something else, and reading it as "already claimed"
  // settled the day off an outage. A leading digit is not a day either.
  assert.equal(ALREADY_CLAIMED.test("24小时内仅可领取一次"), true, "the vendor's own wording is read")
  assert.equal(ALREADY_CLAIMED.test("系统维护，预计24小时后恢复"), false, "a maintenance note about 24 hours is not a claim")
  assert.equal(ALREADY_CLAIMED.test("系统维护，预计124小时后恢复"), false, "nor is a number that merely ends in 24")
  assert.equal(ALREADY_CLAIMED.test("Already claimed"), true)
  assert.equal(ALREADY_CLAIMED.test("once every 24 hours"), true)
  // A sign-in is not the check-in: "signed" alone reads as logging in
  // somewhere, and one device's login note settled the whole day. The
  // check-in's own English words are "checked in" or a "today" beside it.
  assert.equal(ALREADY_CLAIMED.test("Already signed in on another device"), false, "a login elsewhere is not the day")
  assert.equal(ALREADY_CLAIMED.test("Already signed in"), false, "nor is a bare sign-in")
  assert.equal(ALREADY_CLAIMED.test("Already checked in"), true, "checking in is the check-in")
  assert.equal(ALREADY_CLAIMED.test("Already signed today"), true, "and the day itself still counts")
})

test("Retry-After reaches the card, as seconds or as a date", () => {
  assert.equal(retryAfterOf("30"), 30)
  assert.equal(retryAfterOf(String(90)), 90, "a big number is still a number of seconds")
  const sameDay = retryAfterOf(new Date(Date.now() + 90_000).toUTCString())
  assert.ok(sameDay >= 85 && sameDay <= 90, `an HTTP date becomes the seconds it names: ${sameDay}`)
  assert.equal(retryAfterOf(""), 0, "no header, no wait")
  assert.equal(retryAfterOf("soon"), 0, "words are not a wait")
  assert.equal(retryAfterOf("-5"), 0, "a negative wait is no wait")
  assert.equal(retryAfterOf(String(26 * 3600)), 26 * 3600, "a day's window plus its hour is still handed on")
  assert.equal(retryAfterOf(String(26 * 3600 + 1)), 0, "one second past it is not a wait this endpoint gives")
  assert.equal(retryAfterOf(String(7 * 24 * 3600)), 0, "a week is not a wait either: the day rolls in 24 hours")

  return (async () => {
    const p = await CodarPlugin()
    const r = await withFetch(
      { "/v1/daily-sign": () => new Response(JSON.stringify({ message: "too many" }), { status: 429, headers: { "Content-Type": "application/json", "Retry-After": "45" } }) },
      async () => p.auth.checkin(auth),
    )
    assert.equal(r.outcome, "failed")
    assert.match(r.message, /45 秒/, "the wait the vendor named is on the card")
  })()
})

test("a key that is not a string is no key", () => {
  // A damaged plugin-auth.json can hold a number or a list where the key
  // belongs. String() would hand the host "123" to send; tokenOf reads only
  // strings, and a key that is there but unusable says so rather than
  // pretending the account never signed in.
  assert.equal(tokenOf({ type: "api", key: 123 }), "")
  assert.equal(tokenOf({ type: "api", key: ["eyJabc.def.ghi"] }), "")
  assert.equal(tokenOf({ type: "api", key: TOKEN }), TOKEN)
})

test("an address the plugin will send a key to is an http(s) URL or the gateway", () => {
  // magpie joins a request path onto this base and sends the account's key
  // with it, so a value that is not an absolute http(s) URL is refused rather
  // than used.
  assert.equal(baseURL("https://proxy.example/v1/"), "https://proxy.example/v1")
  assert.equal(baseURL("http://127.0.0.1:8080/v1"), "http://127.0.0.1:8080/v1", "a local proxy is the user's own choice")
  assert.equal(baseURL("//evil.example/v1"), "https://api.claw.speedai.com/v1", "a protocol-relative address is no address")
  assert.equal(baseURL("file:///etc/passwd"), "https://api.claw.speedai.com/v1")
  assert.equal(baseURL("javascript:alert(1)"), "https://api.claw.speedai.com/v1")
  // WHATWG reads "https:///v1" as host "v1" with no path: written with an
  // empty authority, the address would send the key to a host named after the
  // first path segment. The writer meant the path, so it is not used.
  assert.equal(baseURL("https:///v1"), "https://api.claw.speedai.com/v1", "an address written with an empty authority is no address")
  assert.equal(baseURL("https:/v1"), "https://api.claw.speedai.com/v1", "nor is one written with a single slash")
  assert.equal(baseURL("https://user:pw@proxy.example/v1"), "https://user:pw@proxy.example/v1", "credentials in the authority are the user's business")
  assert.equal(baseURL(""), "https://api.claw.speedai.com/v1", "and nothing said is the vendor's gateway")
  // Where the line actually is: the gate reads the *scheme*, not the host. A
  // link-local or private address the person wrote down is honoured like any
  // other http(s) origin — the comment used to claim the gate stops a key going
  // "wherever it points", which this line disproves (2026-12-31 review). Saying
  // it out loud is the point: `provider.api` exists to name a relay, a host
  // denylist would break that feature, and the threat it would protect against
  // (another plugin rewriting this entry) can read the credential directly.
  assert.equal(baseURL("http://169.254.169.254/latest/meta-data"), "http://169.254.169.254/latest/meta-data/v1", "the gate does not screen hosts")
  assert.equal(baseURL("http://10.0.0.5:8080/v1"), "http://10.0.0.5:8080/v1", "a private range is the person's own choice too")
  // The scheme and host are lowercased by the URL parser; the path is not, and
  // "already ends in /v1" is a case-sensitive test, so an uppercase path gets
  // another /v1. Measured, not claimed as the nicer reading — a vendor path
  // spelled `/V1` on a relay that is not the gateway's is nobody's sentence yet.
  assert.equal(baseURL("HTTPS://Proxy.Example/V1/"), "https://proxy.example/V1/v1", "the scheme is read case-wise, the path is not")
})

test("an address without a path gets the vendor's /v1, as the gateway does", () => {
  // The vendor's gateway is written without /v1 and the plugin answers
  // ".../v1" beside it, because an OpenAI client joins "/chat/completions" on
  // and an Anthropic one keeps its own "/v1" (the loader's comment, issue #3).
  // A user's own address without a path was handed back as written, so the
  // same clients asked "host/chat/completions": /v1 was there only when the
  // user happened to write it. The default address and a user's bare one now
  // follow one rule.
  assert.equal(baseURL("https://proxy.example"), "https://proxy.example/v1", "a bare host is given the vendor's /v1")
  assert.equal(baseURL("https://proxy.example/"), "https://proxy.example/v1", "a trailing slash is no path either")
  assert.equal(baseURL("https://proxy.example/gateway"), "https://proxy.example/gateway/v1", "an address with a path keeps the vendor's rule under it")
  assert.equal(baseURL("https://proxy.example/gateway/v1"), "https://proxy.example/gateway/v1", "and one that already ends in /v1 is left as it is")
  assert.equal(baseURL("http://127.0.0.1:8080"), "http://127.0.0.1:8080/v1", "a local proxy is the same rule")
  // magpie and both clients join the endpoint by string concatenation, so a
  // base ending in a query or a fragment would put "/chat/completions"
  // inside it. The base is read by scheme, host and path; what was written
  // after the path is not a base an endpoint can be joined onto.
  assert.equal(baseURL("https://proxy.test/gateway?route=chat"), "https://proxy.test/gateway/v1", "a query does not become part of the path")
  assert.equal(baseURL("https://proxy.test/gateway#frag"), "https://proxy.test/gateway/v1", "nor does a fragment")
  assert.equal(baseURL("https://user:pw@proxy.example"), "https://user:pw@proxy.example/v1", "credentials in the authority stay in it")
})

test("a credential that is not a JWT is cut by its shape", () => {
  // The sign-in accepts any visible-ASCII token, so one that is not a JWT has
  // no eyJ to cut by. A server that quotes it back must not put it on a card.
  assert.doesNotMatch(scrubLine("bad key sk-abcdefghijklmnopqrstuvwx", ""), /sk-abcdefghijklmnopqrstuvwx/)
  assert.doesNotMatch(scrubLine("Authorization: Bearer abcdefghijklmnopqrst", ""), /abcdefghijklmnopqrst/)
  assert.match(scrubLine("the reply was fine", ""), /fine/, "prose is left alone")
  // a key folded with a control character is still cut by the key it is
  const folded = "bad token ab​cd.ef.gh here"
  assert.doesNotMatch(scrubLine(folded, "ab​cd.ef.gh"), /ab​cd\.ef\.gh/)
})

test("a body with no stream is still refused past the size cap", async () => {
  // readAnswer counts through the body stream where there is one; a Response
  // that offers only text() (or states its size) must be bounded too, or a
  // vendor answer can be held whole whatever its size.
  const big = "x".repeat(MAX_ANSWER_BYTES + 1)
  await assert.rejects(() => readAnswer({ text: async () => big, headers: new Map() }), /MB/, "an oversized body with no stream is refused")
  const stated = { text: async () => "", headers: { get: (k) => (k === "content-length" ? String(MAX_ANSWER_BYTES + 1) : null) } }
  await assert.rejects(() => readAnswer(stated), /MB/, "and one that states its size is refused before it is read")
  const ok = await readAnswer({ text: async () => "small", headers: new Map() })
  assert.equal(ok.text, "small", "a small body reads through")
})

test("a catalog whose business code refuses is no list, whatever it carries", () => {
  // The vendor's own client checks the body code before reading data
  // (app.asar's ft). A gateway that answers {code:500, data:[…]} must not
  // replace every model with whatever that refusal carried.
  assert.equal(catalogOf({ code: 500, data: [{ id: "x" }] }), null, "a refusing code is no list")
  assert.equal(catalogOf({ code: 401, data: [{ id: "x" }] }), null)
  assert.equal(catalogOf({ code: 200, data: [{ id: "x", protocol: { type: "openai_chat_completions" } }] }).length, 1, "a 200 is read normally")
  assert.equal(catalogOf({ data: [{ id: "x", protocol: { type: "openai_chat_completions" } }] }).length, 1, "and so is a body that names no code")
})

// ---- round 26: the second five-way review ----

test("a 200 that names no claim is not settled by a wait alone", async () => {
  // The "400 beside a readable retry_after" pair says the day is claimed; a
  // 200 with no code and no wording says nothing, and the wait it carries
  // does not say it either — a gateway envelope or another endpoint's notice
  // can carry one. Read as done, the day was settled on a body that never
  // mentioned the claim.
  const p = await CodarPlugin()
  const read = (body) =>
    withFetch(
      {
        "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
        "/v1/daily-sign": { body },
      },
      async () => p.auth.checkin(auth),
    )
  const bare = await read({ data: { retry_after: 3600 } })
  assert.equal(bare.outcome, "failed", "no code and no words is not a claim, whatever the wait")
  const paired = await read({ code: 400, data: { retry_after: 3600 } })
  assert.equal(paired.outcome, "done", "a 400 beside the wait still is the day's")
  assert.match(paired.message, /今天已领/)
})

test("account_restricted is read from the body before the status says anything", async () => {
  // The gateway today answers 403, but the business code is the statement:
  // a 200 carrying it is the same refusal, and read as a plain 200 it fell
  // through to the claim gate or to "sign in again".
  const p = await CodarPlugin()
  const r = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
      "/v1/daily-sign": { body: { code: "account_restricted", message: "API access is restricted." } },
    },
    async () => p.auth.checkin(auth),
  )
  assert.equal(r.outcome, "failed")
  assert.match(r.message, /account_restricted/)
  assert.doesNotMatch(r.message, /重新登录/)
  // the shapes the catch reads are unchanged…
  assert.equal(restricted({ code: "account_restricted" }), true)
  assert.equal(restricted({ message: "account_restricted" }), true)
  // …and so is the vendor's measured sentence when a gateway drops the code:
  // it names the API's access, not some other door.
  assert.equal(restricted({ message: "API access is restricted. Please contact support." }), true)
  // …but a bare "access is restricted" from some other endpoint is not it:
  // the card would send the user past the sign-in step to support.
  assert.equal(restricted({ message: "Access is restricted to administrators" }), false)
})

test("the already-claimed wording needs the claim said with the window", () => {
  // The window and a claim verb are not enough together: a maintenance note
  // ("claiming can resume in 24 hours") and a pause ("sign-in paused within 24 hours") both mention the
  // window near a verb without saying the day is claimed. What the vendor
  // says is the qualifier (only/must/must be) or the "once".
  assert.equal(ALREADY_CLAIMED.test("claiming can resume in 24 hours"), false, "a window followed by an unrelated 领取 is not a claim")
  assert.equal(ALREADY_CLAIMED.test("sign-in paused within 24 hours"), false, "nor is a pause said with the window")
  assert.equal(ALREADY_CLAIMED.test("24小时内可领取一次"), true, "the once-in-the-window wording still is")
  assert.equal(ALREADY_CLAIMED.test("24小时内只能领取一次"), true)
})

test("a body-code refusal names the wait it carries", async () => {
  // HTTP 200 with a business 429/503 in the body: the Retry-After header path
  // already put the wait on the card, but the body's own retry_after was only
  // read for the "already claimed" pair. A rate-limited check-in now says how
  // long to wait instead of looking like a broken account.
  const p = await CodarPlugin()
  const read = (body) =>
    withFetch(
      {
        "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
        "/v1/daily-sign": { body },
      },
      async () => p.auth.checkin(auth),
    )
  const limited = await read({ code: 429, message: "请求过于频繁", data: { retry_after: 45 } })
  assert.equal(limited.outcome, "failed")
  assert.match(limited.message, /请求过于频繁/)
  assert.match(limited.message, /45 秒后可重试/)
  const busy = await read({ code: 503, data: { retry_after: 600 } })
  assert.match(busy.message, /10 分钟后可重试/)
})

test("a success word has to be a success word", async () => {
  // "unsuccessful" and "not successful" carry the letters/characters of success without
  // saying it. Read as a claim they settled the day at zero points.
  const p = await CodarPlugin()
  const read = (body) =>
    withFetch(
      {
        "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
        "/v1/daily-sign": { body },
      },
      async () => p.auth.checkin(auth),
    )
  for (const message of ["签到不成功，请稍后重试", "签到未能成功", "签到没能成功", "领取无法成功", "操作不能成功", "not successful", "The check-in was not successful", "not success", "did not succeed", "unsuccessful", "claim failed"]) {
    const r = await read({ message })
    assert.equal(r.outcome, "failed", `${message} is not a claim`)
  }
  const ok = await read({ message: "领取成功" })
  assert.equal(ok.outcome, "claimed", "the vendor's own wording still is")
  const english = await read({ message: "Sign-in successful" })
  assert.equal(english.outcome, "claimed", "and so is the English word, with its suffix")
})

test("the shape rules cut credentials and leave prose alone", () => {
  // A key that is not a JWT (an sk- key, a `key=value` assignment, a
  // `codar_access_…` string) is cut by its shape; ordinary words that merely
  // share letters are not.
  for (const [text, credential] of [
    ["bad key sk-abcdefghijklmnopqrstuvwx", /sk-abcdefghijklmnopqrstuvwx/],
    ["api_key=abcdef1234567890", /abcdef1234567890/],
    ["token codar_access_abcdefghijklmnop12345", /codar_access_abcdefghijklmnop12345/],
    ["token 0123456789abcdef0123456789abcdef", /0123456789abcdef0123456789abcdef/],
    ["token 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08", /9f86d081/],
  ]) {
    assert.doesNotMatch(scrubLine(text, ""), credential, `${text} is cut`)
  }
  for (const text of [
    "skateboardingcompetition is fun",
    "secretariatplanningcommittee met",
    "secretary-general-of-the-united-nations spoke",
    "Bearer authentication failed",
    "sha256 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
    "md5 0123456789abcdef0123456789abcdef",
    "sha256: 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
    "SHA-256 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
  ]) {
    assert.equal(scrubLine(text, ""), text, `${text} is not a credential`)
  }
  // a known key folded with a control character is cut by the key it is
  assert.equal(scrubLine("bad co​dar_access_abcdef here", "codar_access_abcdef"), "bad … here")
})

test("the models hook survives a provider it cannot read", async () => {
  // `{ auth } = {}` throws on an explicit null, and a models table that came
  // back as an array (the shape a host once persisted) has no entries to hand
  // back: both are "nothing given", not a throw that takes the whole provider
  // list down.
  const p = await CodarPlugin()
  const bare = await p.provider.models(null, null)
  assert.deepEqual(bare, {}, "an explicit null on both sides is an empty answer, not a throw")
  const list = { "/v1/codar/models": { body: { data: [{ id: "x", protocol: { type: "openai_chat_completions" } }] } } }
  const viaArray = await withFetch(list, async () => p.provider.models({ models: [{ id: "y" }] }, { auth: await auth() }))
  assert.ok(viaArray.x, "an array is not a models table, and the vendor's list is still read")
  assert.equal(viaArray.y, undefined, "and the array's entries are not handed back as models")
  const nullProvider = await withFetch(list, async () => p.provider.models(null, { auth: await auth() }))
  assert.ok(nullProvider.x, "a provider with no models table still gets the vendor's list")
})

test("the generator reads the config the way the sign-in does, and refuses what it refuses", async () => {
  // The gates before the request (BOM, an account name, an expiry) were
  // added where the sign-in already had them; without a test, deleting any of
  // them leaves the suite green while the generator fetches with a token the
  // sign-in would have refused.
  const { mkdtempSync } = await import("node:fs")
  const root = mkdtempSync(join(tmpdir(), "codar-gen-"))
  const okBody = { code: 200, data: [{ id: "m", protocol: { type: "openai_chat_completions" }, context_window: 1 }] }
  const run = async (config, fetchImpl) => {
    writeFileSync(join(root, "config.json"), config)
    const logs = []
    const exit = await main({
      argv: ["node", "scripts/catalog.mjs"],
      env: { CODAR_HOME: root },
      out: join(root, "catalog.mjs"),
      fetchImpl: fetchImpl ?? (async () => new Response(JSON.stringify(okBody), { status: 200 })),
      log: { log: (m) => logs.push(String(m)), error: (m) => logs.push(String(m)) },
    })
    return { exit, logs }
  }
  try {
    const now = Math.floor(Date.now() / 1000)
    const good = JSON.stringify({ provider: { speedai: { token: mkToken({ username: "user_1", exp: now + 86400 }) } } })
    // a config written on Windows may carry a BOM; the sign-in reads it, so
    // must this script, or the two disagree about the same file
    const bom = await run("﻿" + good)
    assert.equal(bom.exit, 0, `a BOM config is read, not called corrupt: ${JSON.stringify(bom.logs)}`)
    // a token that names no account cannot fetch a list either
    const noName = await run(JSON.stringify({ provider: { speedai: { token: mkToken({ exp: now + 86400 }) } } }))
    assert.equal(noName.exit, 2)
    assert.ok(noName.logs.some((l) => l.includes("account name")), "and says why")
    // nor can one that has run out — but that one is not a config to fix, it
    // is a credential with no life left, and the endpoint answers 200 without
    // any. This used to be exit 2, which made the drift gate fail on a
    // maintainer's machine for a reason unrelated to drift, with the public
    // read never attempted (measured 2026-12-15). The rule the gate that
    // refuses exists for is kept: the dead token is never sent.
    let used = null
    const lapsed = await run(JSON.stringify({ provider: { speedai: { token: mkToken({ username: "user_1", exp: now - 60 }) } } }), async (_u, init) => {
      used = String(init?.headers?.Authorization ?? "")
      return new Response(JSON.stringify(okBody), { status: 200 })
    })
    assert.equal(lapsed.exit, 0, `an expired token did not fall back: ${JSON.stringify(lapsed.logs)}`)
    assert.equal(String(used ?? "").includes("expired"), false, "and the dead token is never sent")
    assert.ok(lapsed.logs.some((l) => /has expired, so this read is anonymous/.test(l)), "and the skip is said")
    // the request carries an abort signal: a vendor that accepts the
    // connection and never answers must not hang the script
    let signal
    const timed = await run(good, async (_u, init) => {
      signal = init.signal
      return new Response(JSON.stringify(okBody), { status: 200 })
    })
    assert.equal(timed.exit, 0)
    assert.ok(signal instanceof AbortSignal, "the fetch was given an AbortSignal")
    assert.equal(signal.aborted, false, "which has not fired")
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("the embedded catalog still carries the shapes the suite builds on", () => {
  // The suite derives its fixture ids from the catalog; when a regeneration
  // drops the last model of a kind, the failure should be this sentence
  // rather than `undefined.id` at import time.
  assert.ok(CATALOG.some((m) => m.protocol === "anthropic_messages"), "an Anthropic-wire model is in catalog.mjs")
  assert.ok(
    CATALOG.some((m) => m.protocol === "openai_chat_completions" && m.input?.includes("image")),
    "a chat model that takes images is in catalog.mjs",
  )
})

test("a key folded into a message is cut however it is held together", () => {
  // A server that quotes a credential back may wrap it at a space or fold an
  // invisible character into it. The fold used to be recognised only when a
  // control character was present, so a token wrapped at a plain space stayed
  // on the card; and the tolerant pattern built from a long key could grow
  // past what V8 will compile, with the key in the error text.
  // a key the shape rules cannot see: no JWT head, no digit, both halves
  // short — only the folded walk can find this one
  const key = "Zx9AccessTokenABCDEFGHIJKLMNOPQRSTUV"
  const cases = [
    key.slice(0, 12) + "\u0020" + key.slice(12),
    key.slice(0, 12) + "​" + key.slice(12),
    key.slice(0, 12) + "\n" + key.slice(12),
    key.slice(0, 12) + "　" + key.slice(12),
    key.slice(0, 12) + "\u00a0" + key.slice(12),
    key.slice(0, 12) + "\u0001" + key.slice(12),
    key.slice(0, 12) + "\u009f" + key.slice(12),
    // invisible separators outside the old hand-written list: a token folded
    // at any of them used to pass the message and the committed catalog whole
    key.slice(0, 12) + "\u180e" + key.slice(12),
    key.slice(0, 12) + "\u206f" + key.slice(12),
    key.slice(0, 12) + "\ufe0f" + key.slice(12),
    key.slice(0, 12) + "\u3164" + key.slice(12),
    key.slice(0, 12) + "\u034f" + key.slice(12),
    key.slice(0, 12) + "\u115f" + key.slice(12),
    key.slice(0, 12) + "\u2800" + key.slice(12),
  ]
  for (const folded of cases) {
    const out = scrubLine(`bad ${folded} here`, key)
    assert.doesNotMatch(out, /Zx9AccessTok/, `folded key is cut: ${JSON.stringify(out)}`)
  }
  // a very long key is not compiled into a pattern at all: the answer is a
  // string, and no long stretch of the key is on it
  const big = "eyJ" + "Ab9_".repeat(1800)
  const line = scrubLine(`bad ${big.slice(0, 10)}\u000b${big.slice(10)}`, big)
  assert.equal(typeof line, "string")
  assert.ok(!line.includes(big.slice(0, 40)), `no key stretch survives: ${line.slice(0, 40)}`)
})

test("a sign-in that is already claimed may arrive as HTTP 400", async () => {
  // request() throws on a non-2xx before the check-in reads the body, so a
  // vendor answering 400 "Already signed today" was read as a failure with no
  // until — and magpie re-asked every 30 minutes while the card said failed.
  const p = await CodarPlugin()
  const read = (answer) =>
    withFetch({ "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } }, "/v1/daily-sign": answer }, async () => p.auth.checkin(auth))
  const english = await read({ status: 400, body: { code: 400, message: "Already signed today" } })
  assert.equal(english.outcome, "done")
  assert.ok(english.until > Date.now(), "and it carries until, so the host does not re-ask")
  const withWait = await read({ status: 400, body: { code: 400, data: { retry_after: 3600 } } })
  assert.equal(withWait.outcome, "done")
  assert.match(withWait.message, /1 小时后可再领/)
  const refusal = await read({ status: 400, body: { code: 400, message: "请求有误" } })
  assert.equal(refusal.outcome, "failed", "a plain 400 is still a failure")
  assert.match(refusal.message, /请求有误/)
})

test("account_restricted is named on the card whatever code shape carries it", async () => {
  // pointsOf checked the word code only inside its numeric-code branch, so a
  // 200 body carrying account_restricted fell through to "no balance in the
  // answer" — or, with the agent balance readable, to a card that said
  // nothing at all about the restriction.
  const p = await CodarPlugin()
  const refused = () => new Response(JSON.stringify({ code: "account_restricted", message: "API access is restricted." }), { status: 200, headers: { "Content-Type": "application/json" } })
  const u = await withFetch(
    { "/v1/gettoken": refused, "/v1/agent/balance": refused, "/v1/daily-sign/status": refused, "/api/codar/activities/mine": refused },
    async () => p.auth.usage(auth),
  )
  assert.match(u.error, /account_restricted/)
  assert.doesNotMatch(u.error, /没有返回余额/)
  assert.notEqual(u.signIn, "expired")
  // the agent endpoint alone may carry the word code: the general read works
  // (so the card is drawn at all), and only /v1/agent/balance refuses. With
  // the same refusal on both, the general branch answered first and the
  // agent-only return was never reached; and an `!u2.error ||` spelling let
  // an undefined error pass.
  const u2 = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 500 } },
      "/v1/agent/balance": { body: { code: "account_restricted" } },
      "/v1/daily-sign/status": { body: { code: 200, data: { isSigned: false } } },
      "/api/codar/activities/mine": { body: { code: 200, data: [] } },
    },
    async () => p.auth.usage(auth),
  )
  assert.ok(u2.error, "the agent-only restriction is the card's answer, not an empty card")
  assert.match(u2.error, /account_restricted/, `the restriction is named: ${JSON.stringify(u2.error)}`)
  assert.equal(u2.signIn, "", "a restriction is not a lapsed sign-in")
})

test("the generator refuses an unknown argument and names no home directory", async () => {
  // `--chek` was ignored, so a read-only check the user meant ran the default
  // write over catalog.mjs; and a file-system error quotes the absolute path
  // it failed on, which put the home directory into the message next to its
  // shortened form.
  const { mkdtempSync, existsSync } = await import("node:fs")
  const root = mkdtempSync(join(tmpdir(), "codar-gen-"))
  const out = join(root, "catalog.mjs")
  const now = Math.floor(Date.now() / 1000)
  writeFileSync(join(root, "config.json"), JSON.stringify({ provider: { speedai: { token: mkToken({ username: "user_1", exp: now + 86400 }) } } }))
  const okBody = { code: 200, data: [{ id: "m", protocol: { type: "openai_chat_completions" }, context_window: 1 }] }
  const run = (argv, where = out) => {
    const logs = []
    return main({
      argv,
      env: { CODAR_HOME: root },
      out: where,
      fetchImpl: async () => new Response(JSON.stringify(okBody), { status: 200 }),
      log: { log: (m) => logs.push(String(m)), error: (m) => logs.push(String(m)) },
    }).then((exit) => ({ exit, logs }))
  }
  try {
    const typo = await run(["node", "scripts/catalog.mjs", "--chek"])
    assert.equal(typo.exit, 2)
    assert.match(typo.logs.join(" "), /unrecognized argument/)
    assert.equal(existsSync(out), false, "a typo does not write the file")
    // a write into a directory that does not exist: the error is shortened
    const home = homedir()
    const bad = join(home, "codar-gen-absent-dir-probe", "catalog.mjs")
    const failed = await run(["node", "scripts/catalog.mjs"], bad)
    assert.equal(failed.exit, 2)
    assert.ok(failed.logs.join(" ").includes("~"), "the path is shortened")
    assert.ok(!failed.logs.join(" ").includes(home), `no home directory in the message: ${failed.logs.join(" ")}`)
    // the budget passed in is what aborts a vendor that never answers
    const started = Date.now()
    const slow = await main({
      argv: ["node", "scripts/catalog.mjs"],
      env: { CODAR_HOME: root },
      out: join(root, "never.mjs"),
      timeoutMs: 60,
      fetchImpl: (_u, init) =>
        new Promise((_res, rej) => {
          const keep = setTimeout(() => {}, 5000)
          init.signal.addEventListener("abort", () => {
            clearTimeout(keep)
            rej(new DOMException("aborted", "TimeoutError"))
          })
        }),
      log: { log: () => {}, error: () => {} },
    })
    assert.equal(slow, 2)
    assert.ok(Date.now() - started < 5000, "the run ends on its own budget, not the vendor's")
    // a credential echoed in a catalog field is not written to the file
    const token = mkToken({ username: "user_1", exp: now + 86400 })
    const echoed = { code: 200, data: [{ id: "m", display_name: `x${token}`, context_window: 1 }] }
    const file = join(root, "echoed.mjs")
    const exit = await main({
      argv: ["node", "scripts/catalog.mjs"],
      env: { CODAR_HOME: root },
      out: file,
      fetchImpl: async () => new Response(JSON.stringify(echoed), { status: 200 }),
      log: { log: () => {}, error: () => {} },
    })
    assert.equal(exit, 0)
    const written = (await import("node:fs")).readFileSync(file, "utf8")
    assert.ok(!written.includes(token), "the token is not in the committed file")
    assert.ok(!written.includes(token.split(".")[1]), "nor its payload segment")
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("a folded key that straddles the card's cut is still cut", () => {
  // The folding walk and its stripped-copy check used to stop exactly at
  // MAX_SCRUB_CHARS: a key starting a few characters before the cut and folded
  // one separator per character was invisible to both, and the half that
  // survived the slice that follows reached the message — the generator's log
  // included. The scope now reaches past the cut by the key's doubled length.
  const key = "Zx9AccessTokenABCDEFGHIJKLMNOPQRSTUV"
  const folded = [...key].join("\u180e")
  // The leak is the folded form, so the check reads the output with the
  // separators taken out: a contiguous prefix is not what survives \u2014 a run of
  // the key's own characters with an invisible character between each is.
  const bare = (s) => s.replace(/[\s\p{Cf}\p{Mn}\u115f\u1160\u3164\uffa0\u2800]/gu, "")
  for (const start of [MAX_SCRUB_CHARS - 5, MAX_SCRUB_CHARS - 60, MAX_SCRUB_CHARS - 2 * key.length]) {
    const out = bare(scrubLine("x".repeat(start) + folded + "tail", key))
    for (let n = 12; n <= key.length; n++) {
      assert.equal(out.includes(key.slice(0, n)), false, `no ${n}-character prefix of the key survives (start ${start})`)
    }
  }
})

test("the gate quotes every character cmd.exe acts on", async () => {
  // A temp path is allowed to contain an ampersand: cmd.exe splits the line
  // there, so the path was quoted only when it carried a space and a `&` went
  // through unquoted. Space is one of several characters the shell acts on.
  assert.equal(quoteArg("/tmp/a b", true), '"/tmp/a b"', "a space")
  assert.equal(quoteArg("C:\\Temp&x\\codar-tarball-1", true), '"C:\\Temp&x\\codar-tarball-1"', "an ampersand")
  assert.equal(quoteArg("a|b", true), '"a|b"', "a pipe")
  assert.equal(quoteArg("a<b>c^d(e)", true), '"a<b>c^d(e)"', "redirection, caret and parentheses")
  assert.equal(quoteArg('a"b', true), '"a""b"', "an embedded quote is doubled")
  assert.equal(quoteArg("C:\\Temp&x", false), "C:\\Temp&x", "POSIX passes arguments untouched")
})

test("the tarball gate hands every child an environment without the caller's npm flags", () => {
  // `npm publish --dry-run` exports npm_config_dry_run; a child that inherits
  // it packs or installs nothing while saying it did (2026-12-19 review). The
  // gate's own registry and cache settings are the point of the call, so they
  // survive.
  const stripped = cleanEnv({}, { npm_config_dry_run: "true", NPM_CONFIG_CACHE: "/x", PATH: "/bin" })
  assert.equal("npm_config_dry_run" in stripped, false, "the lowercase flag went through")
  assert.equal("NPM_CONFIG_CACHE" in stripped, false, "and so did its Windows spelling")
  assert.equal(stripped.PATH, "/bin", "the rest of the environment stays")
  const kept = cleanEnv({ npm_config_registry: "http://127.0.0.1:1/" }, { npm_config_dry_run: "true" })
  assert.equal(kept.npm_config_registry, "http://127.0.0.1:1/", "the flag this script sets itself is kept")
  // The plugin's runtime overrides and the suite's fixture knobs are the
  // caller's, not the gate's: a test harness that sets CODAR_PROXY_BIN or
  // FAKE_PROXY_LOG around its own suite must not have the gate's probes start
  // that stand-in, and a test that timed out keeps its body running, so the
  // next test's knobs could otherwise reach it (2026-12-23 review: the pair
  // test saw three proxy starts, the third from the timed-out install test's
  // bare probe inheriting CODAR_PROXY_BIN and FAKE_PROXY_LOG).
  const caller = {
    CODAR_PROXY_BIN: "/fake/proxy",
    CODAR_PROXY_NONCE: "n",
    CODAR_PROXY_RETRY_MS: "1",
    CODAR_PLUGIN_DISABLE_NATIVE: "1",
    CODAR_HOME: "/tmp/home",
    CODAR_NATIVE_OUT: "/tmp/out",
    CODAR_TARBALL_GATE: "1",
    FAKE_PROXY_LOG: "/tmp/starts.log",
    FAKE_PROXY_READY_MS: "1",
    FAKE_PROXY_STEPS: "[]",
    PATH: "/bin",
  }
  const noCaller = cleanEnv({}, caller)
  for (const key of Object.keys(caller)) {
    if (key === "PATH") continue
    assert.equal(key in noCaller, false, `${key} from the caller reached the child`)
  }
  assert.equal(noCaller.PATH, "/bin", "PATH is still the caller's")
  const extra = cleanEnv({ FAKE_PROXY_LOG: "/tmp/probe.log", CODAR_TARBALL_GATE: "1" }, caller)
  assert.equal(extra.FAKE_PROXY_LOG, "/tmp/probe.log", "a fixture knob passed by the gate itself survives")
  assert.equal(extra.CODAR_TARBALL_GATE, "1", "and so does the gate's own packed-run marker")
})

test("a missing Bun is a skip, and --require-bun makes it exit 2", { skip: process.platform === "win32" || Boolean(process.env.CODAR_TARBALL_GATE) || Boolean(process.versions.bun), timeout: 240000 }, async () => {
  // Two different answers: a machine without Bun simply skips that half, and a
  // release run that requires Bun has not run the check at all — 2 ("could not
  // run here"), not 1 ("the packed suite failed"). The old code answered 1 for
  // both because a shell 127 never carried ENOENT. The packed suite's Bun half
  // is not this test's subject, so the gate is shown a packed run
  // (CODAR_TARBALL_GATE), which is also how the suite inside a tarball avoids
  // running this gate again.
  //
  // Skipped under bun: the child it starts is bun itself (process.execPath),
  // not the node entry point this gate is. The PATH filter does hide bun from
  // that child (measured 2026-12-23 on bun 1.4.4: spawnSync with the filtered
  // PATH answers "bun was not found"), but each gate run still packs the tree
  // and runs the whole packed node suite inside, about a minute alone; twice
  // that under a loaded machine passed the 110 s child bound and came back
  // with status null instead of 0 or 2. The node run pins the rule; the bun
  // run skips it.
  const { existsSync } = await import("node:fs")
  const { spawnSync } = await import("node:child_process")
  const { fileURLToPath } = await import("node:url")
  const dirs = (process.env.PATH || "").split(":").filter((d) => d && !existsSync(join(d, "bun")))
  const env = { ...process.env, PATH: dirs.join(":"), CODAR_TARBALL_GATE: "1" }
  const here = fileURLToPath(new URL("..", import.meta.url))
  const optional = spawnSync(process.execPath, [join(here, "scripts", "tarball.mjs")], { env, encoding: "utf8", timeout: 110000 })
  assert.equal(optional.status, 0, `a missing Bun is a skip: ${optional.stdout}${optional.stderr}`)
  assert.match(optional.stdout + optional.stderr, /skipped/)
  const required = spawnSync(process.execPath, [join(here, "scripts", "tarball.mjs"), "--require-bun"], { env, encoding: "utf8", timeout: 110000 })
  assert.equal(required.status, 2, `a required Bun that is missing is "could not run": ${required.stdout}${required.stderr}`)
})

test("the gate fails a release run without builds, and skips the check otherwise", { skip: process.platform === "win32" || Boolean(process.env.CODAR_TARBALL_GATE) || Boolean(process.versions.bun), timeout: 1_500_000 }, async () => {
  // The install check needs native/bin, and a tree without it used to report
  // the platform packages as "not installed" and exit 0: a dry run and a fresh
  // clone both passed a check they never ran. A release run
  // (prepublishOnly) passes --require-builds, and no builds there is exit 2.
  // Windows is left out: the suite's Bun half counts as missing there (the
  // gate is shown a packed run), and the install check needs no builds only
  // up to that point.
  const { cpSync, mkdirSync, mkdtempSync, rmSync } = await import("node:fs")
  const { spawnSync } = await import("node:child_process")
  const { fileURLToPath } = await import("node:url")
  const here = fileURLToPath(new URL("..", import.meta.url))
  const tree = mkdtempSync(join(tmpdir(), "codar-nobuilds-"))
  try {
    for (const f of ["package.json", "CHANGELOG.md", "README.md", "LICENSE", "index.mjs"]) cpSync(join(here, f), join(tree, f))
    for (const d of ["lib", "scripts", "native", "test"]) cpSync(join(here, d), join(tree, d), { recursive: true })
    rmSync(join(tree, "native", "bin"), { recursive: true, force: true })
    // and the staged platform packages, which a developer who has run
    // `native:pack` has: copying native/ took them along, and the gate then
    // found packages to install instead of the "no builds in this tree" this
    // test is about (2026-12-05 test review)
    rmSync(join(tree, "native", "packages"), { recursive: true, force: true })
    // This test runs inside a tarball's own suite too: the nested gate must not
    // be told that is a packed run, or its install check would be skipped.
    const { CODAR_TARBALL_GATE: _packed, ...env } = process.env
    // Each run packs this tree and runs the whole suite inside the tarball
    // twice (node, then bun): about a minute alone, and several under a machine
    // running other suites. The point of the two runs is the exit code and the
    // message, so the bound is generous — a killed run says nothing either way.
    // Four children at 280 s each is 1,120 s, which is more than the 600 s budget
    // this test carried, so a loaded machine could hit the budget before a child
    // hit its own bound (2026-12-25 review: the budget is 1,500 s now). And a red
    // sibling test makes this one red by construction — it packs this same tree
    // — so read the inner failure's name before blaming the gate.
    // Skipped under bun for the same reason as the two gate tests above: the
    // child is bun itself (not the node entry point) and the full packed suite
    // took 273 s on this machine (2026-12-23 review); the node run pins it.
    const required = spawnSync(process.execPath, [join(tree, "scripts", "tarball.mjs"), "--require-builds"], { env, encoding: "utf8", timeout: 280000 })
    assert.equal(required.status, 2, `no builds on a release run is "could not check": ${required.stdout}${required.stderr} tree=${tree}`)
    assert.match(required.stderr + required.stdout, /no builds in .*native[\\/]bin/)
    // The packed-run marker says the suite is running inside a tarball; it is
    // not a licence to skip a check the caller explicitly asked for. Both
    // together is still "this run cannot do what it was told": 2.
    const packed = spawnSync(process.execPath, [join(tree, "scripts", "tarball.mjs"), "--require-builds"], { env: { ...env, CODAR_TARBALL_GATE: "1" }, encoding: "utf8", timeout: 280000 })
    assert.equal(packed.status, 2, `a packed marker does not overrule --require-builds: ${packed.stdout}${packed.stderr}`)
    assert.ok(!/install: skipped, this is a packed run/.test(packed.stdout), "and the packed-run skip did not stand")
    const loose = spawnSync(process.execPath, [join(tree, "scripts", "tarball.mjs")], { env, encoding: "utf8", timeout: 280000 })
    assert.equal(loose.status, 0, `without --require-builds the install check is a skip (status ${loose.status}, signal ${loose.signal}): ${loose.stdout}${loose.stderr}`)
    assert.match(loose.stdout + loose.stderr, /install: skipped, no builds in this tree/)
    // A bin directory that holds something and no build is a tree the check
    // cannot run on, not a broken artifact: 2, as a missing tool is.
    mkdirSync(join(tree, "native", "bin"), { recursive: true })
    writeFileSync(join(tree, "native", "bin", ".DS_Store"), "")
    const stray = spawnSync(process.execPath, [join(tree, "scripts", "tarball.mjs")], { env, encoding: "utf8", timeout: 280000 })
    assert.equal(stray.status, 2, `a bin directory with no build is "could not check": ${stray.stdout}${stray.stderr}`)
    assert.match(stray.stderr + stray.stdout, /no build at/)
  } finally {
    rmSync(tree, { recursive: true, force: true })
  }
})

test("a tree with no suite to copy is exit 2, not a suite that passed nothing", { skip: process.platform === "win32" || Boolean(process.env.CODAR_TARBALL_GATE), timeout: 180000 }, async () => {
  // The published package ships no tests, so the gate brings the checkout's
  // `test/` to the unpacked package. A tree where that copy cannot happen must
  // refuse the run: `node --test` in a directory with no test files finds
  // nothing and exits 0, which would report a packed suite that never ran.
  const { cpSync, mkdirSync, mkdtempSync, rmSync } = await import("node:fs")
  const { spawnSync } = await import("node:child_process")
  const { fileURLToPath } = await import("node:url")
  const here = fileURLToPath(new URL("..", import.meta.url))
  const tree = mkdtempSync(join(tmpdir(), "codar-notest-"))
  try {
    for (const f of ["package.json", "CHANGELOG.md", "README.md", "LICENSE", "index.mjs"]) cpSync(join(here, f), join(tree, f))
    // everything but the suite: the same copy the no-builds test makes, minus
    // the test directory this gate depends on
    for (const d of ["lib", "scripts", "native"]) {
      mkdirSync(join(tree, d), { recursive: true })
      cpSync(join(here, d), join(tree, d), { recursive: true })
    }
    rmSync(join(tree, "native", "bin"), { recursive: true, force: true })
    rmSync(join(tree, "native", "packages"), { recursive: true, force: true })
    const { CODAR_TARBALL_GATE: _packed, ...env } = process.env
    // It refuses before running anything, so the bound is a pack's, not a
    // suite's — and it stays below the test's own budget, which is the rule
    // `test/style.test.mjs` enforces (a child killed by the parent's limit
    // reports the SIGTERM instead of the thing under test).
    const run = spawnSync(process.execPath, [join(tree, "scripts", "tarball.mjs")], { env, encoding: "utf8", timeout: 120000 })
    assert.equal(run.status, 2, `a tree with no suite to copy is "could not run": ${run.stdout}${run.stderr}`)
    assert.match(run.stdout + run.stderr, /no test\/ directory/, `and it says which part is missing: ${run.stdout}${run.stderr}`)
  } finally {
    rmSync(tree, { recursive: true, force: true })
  }
})

test("the tarball scratch of a run that is gone is swept, a live one is kept", { timeout: 60_000 }, async () => {
  const { sweepStaleScratch } = await import("../scripts/tarball.mjs")
  const { spawnSync } = await import("node:child_process")
  const live = mkdtempSync(join(tmpdir(), "codar-tarball-"))
  const dead = mkdtempSync(join(tmpdir(), "codar-tarball-"))
  try {
    writeFileSync(join(live, ".codar-owner"), String(process.pid))
    const gone = spawnSync(process.execPath, ["-e", "0"], { stdio: "ignore", timeout: 20_000 })
    assert.ok(gone.pid > 0, "the dead run has a pid to record")
    writeFileSync(join(dead, ".codar-owner"), String(gone.pid))
    sweepStaleScratch()
    assert.equal(existsSync(dead), false, "the scratch of a dead run is removed")
    assert.equal(existsSync(live), true, "the scratch of a live run stays")
  } finally {
    rmSync(live, { recursive: true, force: true })
    rmSync(dead, { recursive: true, force: true })
  }
})

test("every file the package ships is one the gate would notice missing", async () => {
  // `files` decides what ships and the gate's required list decides what it
  // refuses to run without. A shipped file the list leaves out can vanish
  // without the gate saying anything — the packed suite then fails deep
  // inside, or, for a file only the Go tests read, not at all. The two lists
  // are kept the same size, LICENSE aside: nothing installs it.
  const { fileURLToPath } = await import("node:url")
  const { requiredFiles } = await import("../scripts/tarball.mjs")
  const here = fileURLToPath(new URL("..", import.meta.url))
  const shipped = JSON.parse(readFileSync(join(here, "package.json"), "utf8")).files
  const missing = shipped.filter((f) => f !== "LICENSE" && !requiredFiles.includes(f))
  assert.deepEqual(missing, [], "a shipped file the gate does not require")
  // And the other half of the same list: the suite is a checkout's tool, not a
  // user's. It was 52% of the unpacked package before 2026-12-17, and the
  // tarball gate now copies it in from the checkout to run it, so nothing has
  // to ship it. A test/ entry reappearing here would go unnoticed by the check
  // above (the gate's own list would simply grow with it).
  const TEST_FILE = /(?:^|[._-])(?:test|spec)\.(?:[cm]?[jt]sx?|go)$/i
  const tests = shipped.filter((f) => f === "test" || f.startsWith("test/") || TEST_FILE.test(f))
  assert.deepEqual(tests, [], "test code is in the published package")
})

test("the build script refuses an argument it does not know", { timeout: 60000 }, async () => {
  // A misspelt --strict (`--stirct`) used to be ignored and the release-time
  // check silently ran without it. Unknown arguments are exit 2, the same
  // answer the gate and the catalog generator give.
  const { spawnSync } = await import("node:child_process")
  const { fileURLToPath } = await import("node:url")
  const here = fileURLToPath(new URL("..", import.meta.url))
  const run = spawnSync(process.execPath, [join(here, "scripts", "build-native.mjs"), "--check", "--stirct"], { encoding: "utf8" })
  assert.equal(run.status, 2, `an unknown argument to the build script is exit 2: ${run.stdout}${run.stderr}`)
  assert.match(run.stderr + run.stdout, /unrecognized argument/)
})

test("a staged set the manifest cannot reach is reported before it is published", { timeout: 60000 }, async () => {
  // `--check` reported only what was staged; a package.json whose
  // optionalDependencies no longer named a platform package still read as
  // ready, and the first sign of it was an install without the proxy. The
  // manifest is checked too, in the same pass that decides "ready".
  const { cpSync, mkdirSync } = await import("node:fs")
  const { spawnSync } = await import("node:child_process")
  const { fileURLToPath } = await import("node:url")
  const here = fileURLToPath(new URL("..", import.meta.url))
  const tree = mkdtempSync(join(tmpdir(), "codar-manifest-"))
  try {
    mkdirSync(join(tree, "scripts"), { recursive: true })
    mkdirSync(join(tree, "native"), { recursive: true })
    cpSync(join(here, "scripts", "native-packages.mjs"), join(tree, "scripts", "native-packages.mjs"))
    cpSync(join(here, "scripts", "build-native.mjs"), join(tree, "scripts", "build-native.mjs"))
    cpSync(join(here, "native", "binary-name.mjs"), join(tree, "native", "binary-name.mjs"))
    const manifest = JSON.parse(readFileSync(join(here, "package.json"), "utf8"))
    delete manifest.optionalDependencies["magpie-plugin-codar-linux-x64"]
    writeFileSync(join(tree, "package.json"), JSON.stringify(manifest, null, 2))
    const run = spawnSync(process.execPath, [join(tree, "scripts", "native-packages.mjs"), "--check"], { encoding: "utf8" })
    assert.equal(run.status, 1, `a manifest that cannot reach a platform package is not ready: ${run.stdout}${run.stderr}`)
    assert.match(run.stdout + run.stderr, /magpie-plugin-codar-linux-x64 is not in optionalDependencies/)
  } finally {
    rmSync(tree, { recursive: true, force: true })
  }
})

test("the tarball gate refuses an argument it does not know", { timeout: 60000 }, async () => {
  // A misspelt --require-bun used to be ignored, and the Bun half of the gate
  // was silently skipped on a release run. The gate now answers unknown
  // arguments the way the catalog generator does, so a release script that
  // meant to force Bun cannot mistake the skip for a pass.
  const { spawnSync } = await import("node:child_process")
  const { fileURLToPath } = await import("node:url")
  const here = fileURLToPath(new URL("..", import.meta.url))
  const run = spawnSync(process.execPath, [join(here, "scripts", "tarball.mjs"), "--require-bunn"], { encoding: "utf8" })
  assert.equal(run.status, 2, "an unknown argument to the gate is exit 2, not 0")
  assert.match(run.stderr + run.stdout, /unrecognized argument/)
})

test("a failed write leaves the catalog file as it was", async (t) => {
  // The write used to open catalog.mjs with 'w' — a write that failed partway
  // (ENOSPC, an interrupted run) left a truncated file the plugin imports and
  // the suite parses, and the next run anywhere failed over our own write. It
  // now writes a sibling temporary path and renames into place, so a failure
  // touches nothing the plugin reads. The sibling's name is random and
  // created exclusively: the failure is injected by making the directory
  // refuse a new file, which is what a read-only checkout looks like.
  const seeded = 'export const CATALOG = [\n  { "id": "kept", "name": "Kept", "context": 1, "maxOutput": 0, "input": ["text"], "output": ["text"], "protocol": "openai_chat_completions", "reasoning": false }\n]\n'
  const body = { code: 200, data: [{ id: "new", display_name: "New", context_window: 1000 }] }
  const { chmodSync } = await import("node:fs")
  const { dirname } = await import("node:path")
  // A directory that refuses a create is the whole mechanism; root ignores
  // the mode bits, and Windows does not have them, so the case is skipped
  // where it cannot be set up rather than passing without exercising it.
  const probe = await genRun({ body, seeded, onReady: (p) => chmodSync(dirname(p), 0o555), onDone: (p) => chmodSync(dirname(p), 0o755) })
  if (probe.exit === 0) {
    t.skip("this user can create files in a directory marked read-only")
    return
  }
  assert.equal(probe.exit, 2, "a write that cannot complete is exit 2")
  assert.equal(probe.after, seeded, "and the catalog file is exactly what it was")
  assert.match(probe.logs.join("\n"), /cannot write/)
  assert.deepEqual(probe.siblings.filter((n) => n.endsWith(".tmp")), [], "no temporary file is left behind")
})

test("a temporary file another process pre-created is not written through", async (t) => {
  // The temporary name used to be `<out>.<pid>.tmp`: another process in the
  // same directory could create that path as a symlink to a file it wanted
  // overwritten, the write followed it, and the rename then put the symlink
  // at catalog.mjs's own name. The name now carries random bytes and is
  // created exclusively, so the old predictable path is never touched.
  const { symlinkSync, lstatSync } = await import("node:fs")
  const { dirname } = await import("node:path")
  const seeded = 'export const CATALOG = []\n'
  const body = { code: 200, data: [{ id: "new", display_name: "New", context_window: 1000 }] }
  let victim = ""
  let victimText
  let outWasLink
  const run = await genRun({
    body,
    seeded,
    onReady: (p) => {
      victim = join(dirname(p), "victim.txt")
      writeFileSync(victim, "sentinel")
      symlinkSync(victim, `${p}.${process.pid}.tmp`)
    },
    onDone: (p) => {
      victimText = readFileSync(victim, "utf8")
      outWasLink = lstatSync(p).isSymbolicLink()
    },
  })
  if (run.exit === 2 && /cannot write/.test(run.logs.join("\n"))) {
    t.skip("this platform would not create the symlink the case needs")
    return
  }
  assert.equal(run.exit, 0, `the generator ran: ${run.logs.join("\n")}`)
  assert.equal(victimText, "sentinel", "the pre-created link's target received nothing")
  assert.equal(outWasLink, false, "and the catalog is a real file, not the link")
})

test("the tarball gate fails on a Bun that runs and fails", { skip: process.platform === "win32" || Boolean(process.env.CODAR_TARBALL_GATE) || Boolean(process.versions.bun), timeout: 120000 }, async () => {
  // The gate skipped every Bun failure, not just a missing Bun: a suite that
  // failed inside the tarball was reported as "skipped" and the gate exited
  // 0. It now tells the two apart.
  const { mkdtempSync, chmodSync } = await import("node:fs")
  const { spawnSync } = await import("node:child_process")
  const { fileURLToPath } = await import("node:url")
  const bin = mkdtempSync(join(tmpdir(), "codar-fakebin-"))
  try {
    writeFileSync(join(bin, "bun"), "#!/bin/sh\necho fake bun: a test failed\nexit 1\n")
    chmodSync(join(bin, "bun"), 0o755)
    const here = fileURLToPath(new URL("..", import.meta.url))
    // The install check needs a build and a minute; this test is about the
    // Bun half, and the gate already ran when the suite is inside the tarball.
    const run = spawnSync(process.execPath, [join(here, "scripts", "tarball.mjs")], {
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, CODAR_TARBALL_GATE: "1" },
      encoding: "utf8",
      timeout: 110000,
    })
    assert.equal(run.status, 1, `a failing Bun is an error: ${run.stdout}${run.stderr}`)
    assert.match(run.stdout + run.stderr, /bun test failed inside the packed tarball/)
  } finally {
    rmSync(bin, { recursive: true, force: true })
  }
})

test("a vendor that sends headers and then goes quiet cannot hang the generator", { timeout: 15000 }, async () => {
  // AbortSignal.timeout only stops the response headers from hanging. A body
  // that never ends would hold readAnswer for ever, so the read is raced
  // against the same budget.
  const { mkdtempSync } = await import("node:fs")
  const root = mkdtempSync(join(tmpdir(), "codar-gen-"))
  const now = Math.floor(Date.now() / 1000)
  writeFileSync(join(root, "config.json"), JSON.stringify({ provider: { speedai: { token: mkToken({ username: "user_1", exp: now + 86400 }) } } }))
  try {
    const started = Date.now()
    const exit = await main({
      argv: ["node", "scripts/catalog.mjs"],
      env: { CODAR_HOME: root },
      out: join(root, "never.mjs"),
      timeoutMs: 80,
      fetchImpl: async () => new Response(new ReadableStream({ start() {} }), { status: 200, headers: { "Content-Type": "application/json" } }),
      log: { log: () => {}, error: () => {} },
    })
    assert.equal(exit, 2)
    assert.ok(Date.now() - started < 5000, `the run ends on its own budget: ${Date.now() - started} ms`)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("a scan status that refuses is not read for a stale success inside it", () => {
  // The status reader looked only at the innermost status word: a refusal
  // whose data still carried yesterday's {"status":"SUCCESS", token} was a
  // finished sign-in, saved with a token the refusal never handed over.
  const { wechatStatusOf } = testables
  for (const [label, body] of [
    ["a business code", { code: 500, message: "系统繁忙", data: { status: "SUCCESS", token: TOKEN } }],
    ["success:false", { code: 200, success: false, data: { status: "SUCCESS", token: TOKEN } }],
    ["a word code", { code: "account_restricted", message: "restricted", data: { status: "SUCCESS", token: TOKEN } }],
    ["a wrapped code", { code: 200, data: { code: 500, data: { status: "SUCCESS", token: TOKEN } } }],
  ]) {
    const said = wechatStatusOf(body)
    assert.notEqual(said.state, "done", `${label}: a refusal is no sign-in`)
    assert.equal(said.token, undefined, `${label}: and hands over no token`)
  }
  // the vendor's 404 expiry is still an expiry, not a refusal
  assert.equal(wechatStatusOf({ code: 404, message: "二维码已过期", data: { status: "pending" } }).state, "expired")
})

test("an already_claimed word in the wrapper is the day's statement, not a claim", async () => {
  // {code:200, data:{code:"already_claimed", retry_after}} is the vendor
  // saying today is done. Read as this attempt's claim, magpie recorded a
  // check-in that never landed and read credit off a balance that never grew.
  const p = await CodarPlugin()
  const answers = (sign) => ({
    "/v1/gettoken": { body: { code: 200, token: 10, agent_token: 0 } },
    "/v1/daily-sign": { body: sign },
    "/v1/daily-sign/status": { body: { code: 200, data: { isSigned: true, retry_after: 3600 } } },
    "/api/codar/activities/mine": { body: { code: 200, data: [] } },
  })
  const wrapped = await withFetch(answers({ code: 200, data: { code: "already_claimed", retry_after: 3600 } }), async () => p.auth.checkin(auth))
  assert.equal(wrapped.outcome, "done", `the word is the day's statement: ${JSON.stringify(wrapped)}`)
  assert.match(wrapped.message, /今天已领/)
  assert.ok(wrapped.until > Date.now(), "with the wait the answer stated")
  const deep = await withFetch(answers({ code: 200, data: { data: { code: "already_claimed", retry_after: 3600 } } }), async () => p.auth.checkin(auth))
  assert.equal(deep.outcome, "done", "and at any depth")
})

test("a refusal that says it failed is not re-read as already claimed by its wait", async () => {
  // A 400 beside a readable retry_after is the "already claimed" pair, but the
  // vendor also answers 400 with a rate limit or a risk-control notice, and
  // those name a wait too. Words that say failed win over the pair: reported
  // as done, the day was settled and the next question pushed past the wait,
  // with the failure never on the card.
  const p = await CodarPlugin()
  const read = (answer) => withFetch({ "/v1/gettoken": { body: { code: 200, token: 1, agent_token: 0 } }, "/v1/daily-sign": answer }, async () => p.auth.checkin(auth))
  for (const [label, answer] of [
    ["a 200 body", { body: { code: 400, message: "签到失败，请稍后重试", data: { retry_after: 3600 } } }],
    ["an HTTP 400", { status: 400, body: { code: 400, message: "触发风控，请稍后再试", data: { retry_after: 600 } } }],
  ]) {
    const r = await read(answer)
    assert.equal(r.outcome, "failed", `${label} names a failure, not a claim`)
    assert.match(r.message, /失败|风控/)
    assert.match(r.message, /可重试/, `${label} still says when to try again: ${r.message}`)
  }
  // a 400 whose English words negate success is not the pair either, and its
  // wait still reaches the card
  const negated = await read({ status: 400, body: { code: 400, message: "Check-in didn't succeed", data: { retry_after: 600 } } })
  assert.equal(negated.outcome, "failed", "a negated success word is not a claim")
  assert.match(negated.message, /10 分钟后可重试/, `its wait is still said: ${negated.message}`)
  // and a 400 with a wait but no words is no claim either
  const bare = await read({ status: 400, body: { message: "slow down", data: { retry_after: 60 } } })
  assert.equal(bare.outcome, "failed")
  assert.match(bare.message, /1 分钟后可重试/)
})

// ---- wording and reader rules a full-dimension review found unread ----------

test("the day's statement wins over the attempt's when it comes first", async () => {
  // "Already signed successfully today" names the window and the outcome of
  // some earlier claim; reading the success word first made it this attempt's
  // claim, so the card reported a credit of 0 over a day that was settled.
// the vendor's words is the other order: this attempt's claim
  // with the rule appended, and the credit is real.
  const p = await CodarPlugin()
  const read = (body, points) =>
    withFetch(
      {
        "/v1/gettoken": { body: points ?? { code: 200, token: 100, agent_token: 0 } },
        "/v1/daily-sign": { body },
      },
      async () => p.auth.checkin(auth),
    )
  const day = await read({ code: 200, message: "Already signed successfully today" })
  assert.equal(day.outcome, "done", "the window's statement, not this attempt's claim")
  // the same word about a sign-in somewhere else is not the day's statement:
  // 200 is this call's own success, not a day settled on another device
  const elsewhere = await read({ code: 200, message: "Already signed in on another device" })
  assert.equal(elsewhere.outcome, "claimed", "a login elsewhere did not settle the day")
  const claim = await read({ code: 200, message: "领取成功，24小时内仅可领取一次" }, { code: 200, token: 500, agent_token: 0 })
  assert.equal(claim.outcome, "claimed", "this attempt did land")
})

test("a said-claimed day that is then negated is not read as claimed", async () => {
  // A sentence
  // that negates it — "not already claimed", or a question answered "No, not
  // yet" — says the opposite, and reading it as done settled a day that was
  // never claimed.
  const p = await CodarPlugin()
  const read = (message) =>
    withFetch(
      { "/v1/gettoken": { body: { code: 200, token: 100, agent_token: 0 } }, "/v1/daily-sign": { body: { code: 200, message } } },
      async () => p.auth.checkin(auth),
    )
  for (const message of [
    "You have not already claimed today",
    "Already signed today? No, not yet",
    "签到成功？否",
    "今日已签到？否",
    "成功：否",
    "签到成功，否",
    "签到成功了。不，还没有",
    "check-in successful? No.",
    "签到成功。不行",
    "签到成功：不是",
    "签到成功，不是的",
    "签到成功，不是呀",
    "签到成功，不 是",
    "签到成功，不 行",
    "今日已签到" + "谢".repeat(42) + "。不，还没有",
    "别想签到成功",
    "勿签到成功",
    "勿再签到成功",
    "not a single one of these many many words is successful",
    // a numbered answer is still the answer: the stop before 否 is an edge unless a digit
    // follows it (a decimal is the only spelling that is not a stop) (2026-12-27 re-review)
    "签到成功1.否",
    "签到成功 1. 否",
    "签到成功。1. 否",
    "签到成功？1. 否",
    // the denial is read wherever it sits, not inside a fixed window
    ["签到成功", "谢".repeat(60), "，否"].join(""),
  ]) {
    const r = await read(message)
    // failed, not merely "not done": the sentence denies the day and carries
    // no positive signal of its own.
    assert.equal(r.outcome, "failed", `${message} does not say the day is claimed`)
  }
  // and the card must not draw 今天已领 off `isSigned:true` for the same body: the claim's
  // own clause is clean and the sentence after it answers the question in the negative —
  // the row used to fall back on the boolean and the two readers split (2026-12-27 re-review)
  for (const message of [
    "Signed in today? Not yet.",
    "签到成功？否",
    "稍后再试：签到成功？否",
    "成功：否",
    "签到成功，否",
    "签到成功了。不，还没有",
    "check-in successful? No.",
    "You have not 1.5 checked in today",
    "没有今日已签到",
    "not 今日已签到",
    "签到成功1.否",
  ]) {
    for (const isSigned of [true, false]) {
      const shown = await withFetch(
        {
          "/v1/gettoken": { body: { code: 200, token: 100, agent_token: 0 } },
          "/v1/daily-sign/status": { body: { code: 200, data: { isSigned, message } } },
          "/api/codar/activities/mine": { body: { code: 200, data: [] } },
        },
        async () => p.auth.usage(auth),
      )
      assert.match(
        shown.windows.find((w) => w.name === "每日签到")?.display ?? "",
        /还没领/,
        `${message}: a day answered in the negative does not draw 今天已领 (isSigned ${isSigned})`,
      )
    }
  }
})

test("a comma does not carry a negation onto the success word", async () => {
  // "No errors, check-in successful" is a success with an aside; the veto's
  // pre-negation window crossed a comma, so the "No" reached "successful" and
  // the day was reported as failed.
  const p = await CodarPlugin()
  const r = await withFetch(
    { "/v1/gettoken": { body: { code: 200, token: 100, agent_token: 0 } }, "/v1/daily-sign": { body: { message: "No errors, check-in successful" } } },
    async () => p.auth.checkin(auth),
  )
  assert.equal(r.outcome, "claimed", "a comma ends the veto window")
})

test("a negation in one language vetoes a success word in the other", async () => {
// the vendor's words is a negation the veto did not know: it read the
  // Chinese success word, saw no Chinese negator, and settled the day.
  const p = await CodarPlugin()
  const r = await withFetch(
    { "/v1/gettoken": { body: { code: 200, token: 100, agent_token: 0 } }, "/v1/daily-sign": { body: { message: "check-in not 成功" } } },
    async () => p.auth.checkin(auth),
  )
  assert.equal(r.outcome, "failed", "an English negation vetoes 成功")
})

test("成功率 is not a success word, and the failure words the veto was missing are read", async () => {

  // landed; beside a failure word the answer is a failure. And the veto knew

  // built from those settled the day as claimed.
  const p = await CodarPlugin()
  const read = (answer) =>
    withFetch({ "/v1/gettoken": { body: { code: 200, token: 100, agent_token: 0 } }, "/v1/daily-sign": answer }, async () => p.auth.checkin(auth))
  for (const [label, answer] of [
    ["成功率 beside 失败", { body: { code: 200, message: "签到失败，成功率 0%" } }],
    ["不可用 with a wait", { body: { code: 400, message: "签到暂不可用", data: { retry_after: 60 } } }],
    ["系统错误", { body: { code: 200, message: "系统错误，请稍后重试" } }],
    ["rate limited", { body: { code: 200, message: "rate limited, please try later" } }],
    ["service not available", { body: { code: 200, message: "service not available now" } }],
  ]) {
    const r = await read(answer)
    assert.equal(r.outcome, "failed", `${label} is not a claim`)
  }

// the vendor's words says nothing about this attempt, and reading the

  const rate = await read({ body: { message: "今日签到成功率 100%" } })
  assert.equal(rate.outcome, "failed", "成功率 is not the success word")

  // not fire on the denial that contains them.
  const clean = await read({ body: { message: "签到成功，无错误" } })
  assert.equal(clean.outcome, "claimed", "no errors is not an error")
})

test("a success flag spelled as the string \"false\" is a refusal", async () => {
  // A JSON API may spell the flag "false"/0/"no"; read as the boolean false
  // only, {success:"false", code:200} was a claim.
  const p = await CodarPlugin()
  const r = await withFetch(
    { "/v1/gettoken": { body: { code: 200, token: 100, agent_token: 0 } }, "/v1/daily-sign": { body: { code: 200, success: "false", message: "boom" } } },
    async () => p.auth.checkin(auth),
  )
  assert.equal(r.outcome, "failed", "the string \"false\" is a refusal flag too")
})

test("a wait the gateway stated on a 2xx answer still reaches the card", async () => {
  // request() surfaced Retry-After only on a non-2xx answer; a 200 whose
  // *business* code refuses (429/503 in the body) lost the header's wait and
  // the card said nothing about when to try again.
  const p = await CodarPlugin()
  const r = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 100, agent_token: 0 } },
      "/v1/daily-sign": () => new Response(JSON.stringify({ code: 429, message: "too many requests" }), { status: 200, headers: { "retry-after": "120" } }),
    },
    async () => p.auth.checkin(auth),
  )
  assert.equal(r.outcome, "failed")
  assert.match(r.message, /2 分钟后可重试/, `the header's wait is said: ${r.message}`)
})

test("a Retry-After is read only when it is a number or an HTTP date, and never clamped", () => {
  const { headerWaitOf } = testables
  assert.equal(retryAfterOf("3600"), 3600)
  assert.equal(retryAfterOf("93600"), 93600, "a day and two hours is still a wait the header can name")
  assert.equal(retryAfterOf("604801"), 0, "past a week is not a wait this day can produce, not a clamped week")
  assert.equal(retryAfterOf("3600.5"), 0, "a fractional value is not a number of seconds and is not a date")
  assert.equal(retryAfterOf("tomorrow"), 0, "a word is neither")
  assert.equal(retryAfterOf("0"), 0)
  const minute = retryAfterOf(new Date(Date.now() + 60_000).toUTCString())
  assert.ok(minute >= 55 && minute <= 60, `an HTTP date is the wait it names: ${minute}`)
  assert.equal(retryAfterOf(String(Date.now() + 60_000)), 0, "a bare epoch number is seconds, and far past a week")
  assert.equal(typeof headerWaitOf, "function")
})

test("saidNo reads the refusal flag in the spellings a JSON API uses", () => {
  const { saidNo } = testables
  for (const v of [false, 0, "false", "False", "0", "no", " no "]) assert.equal(saidNo(v), true, `${JSON.stringify(v)} is a refusal`)
  for (const v of [true, 1, "true", "", null, undefined, {}, [], "ok", "no way"]) assert.equal(saidNo(v), false, `${JSON.stringify(v)} is not`)
})

test("a business code is a word, wherever the vendor put it, and a number is not one", () => {
  assert.equal(errorCodeOf({ error: { code: "account_restricted" } }), "account_restricted", "error.code is read")
  assert.equal(errorCodeOf({ code: "401" }), "", "a numeric code is not a business code word")
  assert.equal(errorCodeOf({ detail: { code: "account_restricted" } }), "account_restricted")
  assert.equal(errorCodeOf({ data: { error: { code: "account_restricted" } } }), "account_restricted", "data.error.code is read")
  assert.equal(errorCodeOf({ data: { code: "rate_limited" } }), "rate_limited")
  assert.equal(restricted({ error: { code: "account_restricted" } }), true, "restricted reads error.code too")
})

test("a balance read that says success:false is a refusal, not a balance of 0", async () => {
  const p = await CodarPlugin()
  const u = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, success: false, token: 100 } },
      "/v1/agent/balance": { body: { code: 200, success: false, balance: 5 } },
      "/v1/daily-sign/status": { body: { code: 200, data: { isSigned: true } } },
      "/api/codar/activities/mine": { body: { code: 200, data: [] } },
    },
    async () => p.auth.usage(auth),
  )
  assert.ok(u.error, "an explicit refusal is an error card, not a balance")
  assert.equal(u.windows, undefined, "and nothing is drawn from it")
})

test("the agent balance is not read out of a refusal that echoes one", async () => {
  // gettoken answers general points; /v1/agent/balance is a second read and
  // may refuse with success:false while still echoing a stale balance. Read

  const p = await CodarPlugin()
  const u = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 300, agent_token: null } },
      "/v1/agent/balance": { body: { code: 200, success: false, balance: 5 } },
      "/v1/daily-sign/status": { body: { code: 200, data: { isSigned: true } } },
      "/api/codar/activities/mine": { body: { code: 200, data: [] } },
    },
    async () => p.auth.usage(auth),
  )
  assert.equal(u.error, undefined)
  assert.ok(u.windows.some((w) => w.name === "点数余额"), "the general balance is still drawn")
  assert.ok(!String(u.balance ?? "").includes("Agent 5"), `the refused agent balance is not on the card: ${u.balance}`)
  assert.ok(!u.windows.some((w) => w.balance === 5), "nor in a window")
})

test("a catalog refusal stated in the nested code, or as success:false, is no list", () => {
  const rows = [{ id: "m", display_name: "M", context_window: 1000, protocol: { type: "openai_chat_completions" } }]
  assert.equal(catalogOf({ catalog: { code: 500, data: rows } }), null, "a nested refusal is a refusal")
  assert.equal(catalogOf({ success: false, data: rows }), null, "an explicit refusal is a refusal")
  assert.equal(catalogOf({ code: 200, data: [] })?.length, 0, "an empty list the vendor answered is still an answer")
})

test("an activity read that says success:false is no activity", () => {
  const now = Math.floor(Date.now() / 1000)
  assert.deepEqual(runningActivities({ success: false, data: [{ free_until: now + 3600, remaining_quota: null, model_ids: ["a"] }] }), [])
})

test("a protocol the vendor states as a bare string is read", () => {
  assert.equal(protocolOf({ protocol: "openai_responses" }), "openai_responses", "a string protocol is read, not defaulted to chat")
  assert.equal(protocolOf({ protocol: { type: "anthropic_messages" } }), "anthropic_messages")
  assert.equal(protocolOf({}), "openai_chat_completions")
  assert.equal(protocolOf({ protocol: "something_else" }), "", "a protocol this host cannot serve is not chat")
})

test("a token count past what a context window can be is not a size to plan for", () => {
  assert.equal(modelOf({ id: "m", context: 1e15 }).limit.context, 0, "1e15 is not a window")
  assert.equal(modelOf({ id: "m", context: 2_000_000 }).limit.context, 2_000_000, "a real window survives")
})

test("a short key spelled with a separator of its own alphabet is still cut", () => {
  // A password (or an SMS code) is shorter than the spread walk's floor, so a
  // vendor echoing it with a dot between its characters — "h.u.n.t.e.r.4.2" —
  // reached the card and magpie's log. The projection drops the separators;
  // a short key asks for the whole key back (a partial match at eight
  // characters is what the floor was there to avoid), so the cut is exact.
  assert.equal(cutKey("bad password h.u.n.t.e.r.4.2", "hunter42"), "bad password …")
  assert.equal(cutKey("bad password h_u_n_t_e_r_4_2", "hunter42"), "bad password …")
  assert.equal(cutKey("code 1-2-3-4-5-6", "123456"), "code …")
  // the same separators in prose that does not spell the key stay readable
  assert.equal(cutKey("version v1.2.3.4 released", "hunter42"), "version v1.2.3.4 released")
})

test("a token spelled in two-character groups around dots is cut where no key is known", () => {
  // The keyless shape rule knew one character between dots. Two characters a
  // group — "ey.Jh.bG.ci…" — read as ordinary prose, and a hostile status
  // message could put the account's token on the page in that spelling. The
  // chain is built per segment so the token's own dots stay separators, the
  // way an obfuscating server writes it.
  const visible = (s) => String(s).replace(/[^A-Za-z0-9_-]/g, "")
  const prefix = visible(TOKEN).slice(0, 40)
  const spelled = (dot) => TOKEN.split(".").map((seg) => seg.match(/[\s\S]{1,2}/g).join(dot)).join(".")
  for (const [label, dotted] of [["one dot", spelled(".")], ["two dots", spelled("..")]]) {
    // A phone number and an identity number are not credentials, so no walk above touched
    // them — and the SMS endpoint is the one place the vendor's own sentence names one. Enough
    // is kept to say which number the sentence means (2026-12-31 review).
    const numbered = scrubShapes("已发短信到 13812345678（身份证 11010119900307123X），旧式 110101900307123", "")
    assert.ok(!numbered.includes("13812345678"), `a mobile number reached the card: ${numbered}`)
    assert.ok(!numbered.includes("11010119900307123X"), "and so did an identity number")
    assert.ok(!numbered.includes("110101900307123"), "and the 15-digit form")
    assert.match(numbered, /138\*\*\*\*5678/, "the mask keeps the head and the tail")
    assert.equal(
      scrubShapes("上下文 1000000 上限 262144，重试 120 秒", ""),
      "上下文 1000000 上限 262144，重试 120 秒",
      "a figure that is nobody's number is left alone",
    )
    const cut = scrubShapes(dotted, "")
    assert.ok(!visible(cut).includes(prefix), `${label}: no run of the token survives: ${cut}`)
    assert.equal(scrubShapes(`失败 ${dotted}`, "").startsWith("失败"), true, `${label}: the sentence keeps its words`)
    assert.ok(!visible(scrubShapes(`失败 ${dotted}`, "")).includes(prefix), `${label}: and none of the token`)
  }
  // an ordinary sentence and an abbreviation do not turn into ellipses
  assert.equal(scrubShapes("released v1.2.3 with no dots between words", ""), "released v1.2.3 with no dots between words")
  assert.equal(scrubShapes("See U.S.A. and U.K. for details", ""), "See U.S.A. and U.K. for details")
})

test("the host's cancellation is found in the argument it actually arrives in", async () => {
  // magpie 0.1.4824 calls usage(getAuth, provider, { signal }) and
  // checkin(getAuth, provider): the second argument is a serialized copy of the
  // provider, so a hook that read only its second argument saw no signal at all
  // (2026-11-27 review, verified against the host's own JS).
  const p = await CodarPlugin()
  const ac = new AbortController()
  ac.abort()
  const u = await p.auth.usage(auth, { id: "codar", options: {} }, { signal: ac.signal })
  assert.equal(u.signIn, "")
  assert.match(u.error, /取消/)
  const c = await p.auth.checkin(auth, { id: "codar", options: {} }, { signal: ac.signal })
  assert.equal(c.outcome, "failed")
  assert.match(c.message, /取消/)
  // and the second-argument shape a host might use still works
  const u2 = await p.auth.usage(auth, { signal: ac.signal })
  assert.match(u2.error, /取消/)
})

test("a cancellation that arrives mid-flight does not write the claim", async () => {
  // The day is spent by the POST; an answer nobody waits for would leave the
  // card saying failed over a claim that landed. The check-in's own read
  // aborts first, and the write is never sent.
  const p = await CodarPlugin()
  const ac = new AbortController()
  const seen = []
  const real = globalThis.fetch
  globalThis.fetch = async (url) => {
    seen.push(String(url))
    // The points read before the claim is where the host gives up; the read
    // fails with the abort and the hook must not go on to write.
    ac.abort()
    throw Object.assign(new Error("aborted"), { name: "AbortError" })
  }
  try {
    const r = await p.auth.checkin(auth, { id: "codar" }, { signal: ac.signal })
    assert.equal(r.outcome, "failed", `a cancelled check-in reported ${JSON.stringify(r)}`)
    assert.match(r.message, /取消/)
    assert.equal(seen.some((u) => u.includes("/v1/daily-sign")), false, "the claim was written after the host cancelled")
  } finally {
    globalThis.fetch = real
  }
})

test("a claim word beside a false boolean is the day claimed", async () => {
  // {code:"already_claimed", isSigned:false} drew 「今天还没领，现在可以领」 and
  // the click answered 400 (2026-11-27 review): the word is the vendor's own
  // statement that the day is gone.
  const p = await CodarPlugin()
  const rowFor = async (body) =>
    withFetch(
      {
        "/v1/gettoken": { body: { code: 200, agent_token: 0 } },
        "/v1/agent/balance": { body: { code: 200, data: {} } },
        "/api/user/self": { body: { code: 200, data: {} } },
        "/v1/daily-sign/status": { body },
      },
      async () => (await p.auth.usage(auth)).windows?.find((w) => w.name === "每日签到"),
    )
  const conflict = await rowFor({ code: 200, data: { code: "already_claimed", isSigned: false, retry_after: 0 } })
  assert.equal(conflict?.display, "今天已领", "a claim word beside isSigned:false offered the claim again")
  const plain = await rowFor({ code: 200, data: { isSigned: false, retry_after: 0 } })
  assert.equal(plain?.display, "今天还没领，现在可以领", "a plain false stopped offering the claim")
  // A refusal or an expiry beside the claim word is the fix the user needs,
  // not a claim: reading the word alone drew 「今天已领」 over an account
  // restriction and over a dead token (2026-11-27 review).
  const restrictedWord = await rowFor({ code: 200, data: { code: "already_claimed", isSigned: false, error: { code: "account_restricted" } } })
  assert.notEqual(restrictedWord?.display, "今天已领", "an account restriction was drawn as a claimed day")
  const expiredWord = await rowFor({ code: 200, data: { code: "already_claimed", isSigned: false, detail: { code: "token_expired" } } })
  assert.notEqual(expiredWord?.display, "今天已领", "an expired token was drawn as a claimed day")
  // The word is read wherever the wrapper chain states it, not only one level
  // down: wrapping the same answer in another data object hid it.
  const deep = await rowFor({ code: 200, data: { code: 200, data: { code: "already_claimed", data: { isSigned: false, retry_after: 0 } } } })
  assert.equal(deep?.display, "今天已领", "a claim word two levels down was missed")
})

test("a negative remaining quota keeps the free-model row instead of dropping it", () => {
  // -1 is the vendor's "no number" sentinel. The filter read `<= 0` and the row
  // vanished while the models were still free (2026-11-27 review); 0 is the one
  // value that means exhausted.
  const future = Math.floor(Date.now() / 1000) + 3600
  const rows = (remaining) => runningActivities({ code: 200, data: [{ free_until: future, model_ids: ["a"], remaining_quota: remaining, user_quota_limit: 500 }] })
  assert.equal(rows(-1).length, 1, "a negative sentinel dropped the activity")
  assert.equal(rows(0).length, 0, "an exhausted pool kept the activity")
  assert.equal(rows(null).length, 1, "an unlimited pool dropped the activity")
  assert.equal(rows("x").length, 0, "an unreadable value was drawn as unlimited")
})

test("a hook the host has given up on stops, instead of reading for its own deadline", async () => {
  // magpie can cancel a card (a closed panel, a refresh it abandoned). Without
  // the signal the four reads still ran for their own 8 s and a proxy start
  // behind them held the one process every plugin shares.
  const p = await CodarPlugin()
  const ac = new AbortController()
  ac.abort()
  const u = await p.auth.usage(auth, { signal: ac.signal })
  assert.equal(u.signIn, "", "an aborted card asked for a re-login")
  assert.match(u.error, /取消/)
  const c = await p.auth.checkin(auth, { signal: ac.signal })
  assert.equal(c.outcome, "failed")
  assert.match(c.message, /取消/)
  // a signal the host did not pass is the same as no cancellation
  const ok = await withFetch({ "/v1/gettoken": { body: { code: 200, token: 5, agent_token: 0 } } }, async () => p.auth.usage(auth))
  assert.equal(ok.signIn, undefined, "a healthy read with no signal lost its answer")
})

test("a labelled echo is cut, and a two-character key does not cut a port or a hash", () => {
  // A gateway writes the value against a label — "code=…", "hex 0x…" — and
  // reading the "=" or the "0x" as part of the run left the value readable
  // (2026-11-27 review). A two-character key is the other way round: its two
  // bytes are a port number and a slice of any digest, and searching encodings
  // for them cut whole hashes that had nothing to do with it.
  const code = "246802"
  assert.match(scrubShapes("验证码 code=MjQ2ODAy 已失效", code), /code=…/, "a base64 echo after = survived")
  assert.match(scrubShapes("验证码 hex=0x323436383032 已失效", code), /0x…/, "a hex echo after 0x survived")
  const port = "端口 6162 连接失败，版本 0.3.5"
  assert.equal(scrubShapes(port, "ab"), port, "a two-character key cut a port number")
  const digest = "sha1 09f7e02fd1b93e1ee6b7bdd0f5a4b0c7d8e9f012，版本 0.3.5"
  assert.equal(scrubShapes(digest, "ab"), digest, "a two-character key cut a whole digest")
  // and the key itself is still cut plainly, wherever it stands
  assert.match(scrubShapes("password ab rejected", "ab"), /…/, "the plain key was not cut")
})

test("a short credential's encoded forms are cut too, and only its own", () => {
  // A six-digit SMS code or a nine-character password is under the length
  // every encoded-run rule looks for, so a gateway that echoed it in base64 or
  // hex left it readable (2026-11-26 review). The exact encodings of a KNOWN
  // key are cut at any length — a run that spells this key cannot be anything
  // else — while the sentence around it stays.
  const code = "246802"
  const b64 = Buffer.from(code, "utf8").toString("base64")
  const hex = Buffer.from(code, "utf8").toString("hex")
  for (const [label, said] of [
    ["base64", `验证码 ${b64} 已失效`],
    ["base64url without padding", `验证码 ${b64.replace(/=+$/, "")} 已失效`],
    ["hex", `code ${hex} expired`],
    ["HEX", `code ${hex.toUpperCase()} expired`],
    ["plain", `code ${code} expired`],
  ]) {
    const cut = scrubShapes(said, code)
    assert.ok(!cut.includes(code) && !cut.includes(b64) && !cut.includes(hex), `${label}: ${cut}`)
    assert.ok(cut.includes("已失效") || cut.includes("expired"), `${label}: the sentence lost its words: ${cut}`)
  }
  const password = "AuditPa55"
  const pb64 = Buffer.from(password, "utf8").toString("base64")
  assert.ok(!scrubShapes(`password ${pb64} rejected`, password).includes(pb64), "a short password encoded in base64 survived")
  // and the rest of the sentence is untouched: no key, no cut
  assert.equal(scrubShapes("the release is 0.3.5, see U.S.A.", password), "the release is 0.3.5, see U.S.A.")
})

test("a credential folded with a mark the fold walk did not know is still cut", () => {
  // U+20DD (combining enclosing circle) is neither \s nor a control; the shape
  // pass allowed \s between segments only, so a token folded with it passed
  // through whole. With no key to cut by (a getAuth that threw), the shape
  // rules are the only defence.
  const mark = String.fromCharCode(0x20dd)
  const folded = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0" + mark + ".c2lnbmF0dXJlLWhlcmU"
  const out = scrubLine(`the server said ${folded} back`, "")
  assert.ok(!out.includes("eyJzdWIi"), `the folded token is cut: ${out}`)
  assert.ok(!out.includes("c2lnbmF0dXJl"), `and so is the half after the mark: ${out}`)
})

test("a key folded many separators per character near the cut is still cut", () => {
  // The walk's scope reached only two separators per key character past the
  // card's cut; a server that folds three leaves the tail of the key outside
  // that window. The stripped-copy fallback now looks at the whole text.
  const key = "abcdefghijklmnopqrstuvwxyz0123456789"
  const folded = key.split("").join("   ")
  const text = "x".repeat(MAX_SCRUB_CHARS - 4) + folded
  // cutKey, not scrubLine: scrubLine cuts to the card's length first, which
  // hides the tail of the key from the assertion as well as from the card.
  const out = cutKey(text, key)
  assert.ok(!out.includes(folded) && !out.includes(key), "the folded key does not survive")
})

test("--check never prints the token, even out of the old catalog file", async () => {
  // The old file's values are printed as they were written. A catalog
  // regenerated before the token cut existed would put the credential in the
  // terminal and in CI logs; the diff line is cut by the key.
  const key = mkToken({ username: "user_1", exp: Math.floor(Date.now() / 1000) + 86400 })
  const seeded = render([
    { id: "m", name: `old ${key}`, context: 1000, maxOutput: 0, input: ["text"], output: ["text"], protocol: "openai_chat_completions", reasoning: false },
  ])
  const { exit, logs } = await genRun({
    body: { code: 200, data: [{ id: "m", display_name: "new", context_window: 2000 }] },
    seeded,
    argv: ["--check"],
    token: key,
  })
  assert.equal(exit, 1, "the record moved")
  assert.ok(logs.some((l) => l.startsWith("changed:")), "the moved record is named")
  assert.ok(!logs.join("\n").includes(key), "the token is cut out of the old value")
})

test("a token split across two fields stops the generator instead of reaching the file", async () => {
  // The cut is by the key, so neither half matches it; only the last gate —
  // every 32-character window of the token, looked for in each string the
  // file is built from — sees the two pieces for what they are.
  const key = mkToken({ username: "user_1", exp: Math.floor(Date.now() / 1000) + 86400 })
  const half = Math.floor(key.length / 2)
  const { exit, after, logs } = await genRun({
    body: {
      code: 200,
      data: [
        { id: "a", display_name: key.slice(0, half), context_window: 1000 },
        { id: "b", display_name: key.slice(half), context_window: 1000 },
      ],
    },
    token: key,
  })
  assert.equal(exit, 2, "a leak we cannot cut is a failed run, not a written file")
  assert.equal(after, null, "nothing is written")
  assert.match(logs.join("\n"), /part of the account token/)
})

test("a config that is not a regular file fails the sign-in and the generator alike", async () => {
  // A directory where the config belongs: one descriptor decides the shape and
  // the bytes (fstat on the open descriptor, not a stat of the path), so a FIFO
  // cannot block the read and both readers say the same thing.
  const { mkdirSync, mkdtempSync } = await import("node:fs")
  const root = mkdtempSync(join(tmpdir(), "codar-cfg-"))
  mkdirSync(join(root, "config.json"))
  try {
    const asDir = appToken(join(root, "config.json"))
    assert.match(asDir.error, /读不了/, "the sign-in says it could not read it")
    assert.doesNotMatch(asDir.error, /先在这台机器上登录/, "and does not send them to sign in again")
    const outPath = join(root, "catalog.mjs")
    const logs = []
    const exit = await main({ argv: ["node", "scripts/catalog.mjs"], env: { CODAR_HOME: root }, out: outPath, log: { log: (m) => logs.push(String(m)), error: (m) => logs.push(String(m)) } })
    assert.equal(exit, 2, "the generator cannot read a directory as a config")
    assert.ok(!existsSync(outPath), "and writes nothing")
    assert.match(logs.join("\n"), /not a regular file/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("the contract fields magpie reads are all there", async () => {
  // host.js reads auth.provider, provider.id, each method's type, and the
  // package's main/exports. None of them was pinned: a rename of any one
  // would leave the suite green and the plugin unloadable (or its models
  // filed under the wrong provider).
  const p = await CodarPlugin()
  assert.equal(p.auth.provider, "codar", "auth is filed under the provider id")
  assert.equal(p.provider.id, "codar", "the provider names itself")
  assert.equal(typeof p.auth.loader, "function", "the loader is the one place the key is read")
  assert.ok(p.auth.methods.length >= 1)
  // api methods carry the key; the phone-and-SMS one is an oauth method whose
  // page the host opens (host.js's authorize), so both types are expected.
  for (const m of p.auth.methods) assert.ok(["api", "oauth"].includes(m.type), `sign-in method ${m.label} has a type the host reads`)
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"))
  assert.equal(pkg.main, "./index.mjs", "the host loads the package by main")
  assert.equal(pkg.exports, "./index.mjs", "and by exports")
  assert.ok(pkg.files.includes("index.mjs") && pkg.files.includes("lib/internal.mjs") && pkg.files.includes("lib/catalog.mjs"), "the entry and the modules it loads ship")
  assert.match(pkg.engines.node, />=\s*20/, "the runtime the plugin claims is stated")
})

test("a model record that echoes the account's own token is not served", async () => {
  // The vendor's answer is data, and a hostile or compromised gateway can put
  // the account's token in an id or a name. The id is dropped when it changes
  // under the cut; a name is cut and kept.
  const p = await CodarPlugin()
  const body = {
    code: 200,
    data: [
      { id: `model-${TOKEN}`, display_name: "Leak", context_window: 1000 },
      { id: "clean", display_name: `name ${TOKEN}`, context_window: 1000 },
    ],
  }
  const models = await withFetch({ "/v1/codar/models": { body } }, async () => p.provider.models({ models: {} }, { auth: { type: "api", key: TOKEN } }))
  assert.ok(!Object.hasOwn(models, `model-${TOKEN}`), "an id carrying the token is not served")
  assert.ok(!Object.hasOwn(models, "model-…"), "and the record is dropped, not renamed to an id no request can ask for")
  assert.deepEqual(Object.keys(models), ["clean"], "only the clean record is served")
  assert.ok(!JSON.stringify(models).includes(TOKEN), "and the token is cut out of its name")
})

test("a restriction or expiry on the second balance read is the account's answer", async () => {
  // The agent balance is the other half of the same account. When the first
  // read failed, a restriction or expiry there used to be swallowed and the
  // card reported the first read's error while the account was actually
  // restricted or signed out; a restriction is the answer even when the first
  // read worked.
  const p = await CodarPlugin()
  const routes = (agent, points = { code: 200, token: 300, agent_token: null }) => ({
    "/v1/gettoken": () => new Response(JSON.stringify(points), { status: 200 }),
    "/v1/agent/balance": agent,
    "/v1/daily-sign/status": { body: { code: 200, data: { isSigned: true } } },
    "/api/codar/activities/mine": { body: { code: 200, data: [] } },
  })
  const restricted = () => new Response(JSON.stringify({ detail: { code: "account_restricted", message: "API access is restricted" } }), { status: 403 })
  const failedFirst = await withFetch(routes(restricted, { detail: "boom" }), async () => p.auth.usage(auth))
  assert.match(failedFirst.error ?? "", /account_restricted/, "the restriction is said, not the first read's error")
  const expired = () => new Response(JSON.stringify({ code: 401, message: "Invalid token" }), { status: 200 })
  const signedOutRead = await withFetch(routes(expired, { detail: "boom" }), async () => p.auth.usage(auth))
  assert.equal(signedOutRead.signIn, "expired", "an expiry on the second read asks for a sign-in")
  const stillRestricted = await withFetch(routes(restricted), async () => p.auth.usage(auth))
  assert.match(stillRestricted.error ?? "", /account_restricted/, "and a restriction is said even when the first read worked")
})

test("a status read that says success:false draws no row, whatever it echoes", async () => {
  const p = await CodarPlugin()
  const u = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 300, agent_token: 0 } },
      "/v1/agent/balance": { body: { data: { agent_balance: 0 } } },
      "/v1/daily-sign/status": { body: { success: false, data: { isSigned: true, retry_after: 60 } } },
      "/api/codar/activities/mine": { body: { code: 200, data: [] } },
    },
    async () => p.auth.usage(auth),
  )
  assert.ok(!u.windows.some((w) => w.name === "每日签到"), "a refused status is no state")
})

test("the gate's missing npm and tar are exit 2, and a % is quoted", { timeout: 60000 }, async () => {
  // % is not a quoting case: cmd.exe expands %NAME% even inside quotes, and
  // the gate refuses such an argument instead (see shellSafe).
  // a PATH with no npm: the gate cannot pack, which is "could not run here"
  const { mkdtempSync, rmSync } = await import("node:fs")
  const { spawnSync } = await import("node:child_process")
  const { fileURLToPath } = await import("node:url")
  const empty = mkdtempSync(join(tmpdir(), "codar-nonpm-"))
  try {
    const r = spawnSync(process.execPath, [fileURLToPath(new URL("../scripts/tarball.mjs", import.meta.url))], {
      env: { PATH: empty, HOME: empty, TMPDIR: empty, SystemRoot: process.env.SystemRoot ?? "" },
      encoding: "utf8",
    })
    assert.equal(r.status, 2, `a missing npm is "could not run here": ${r.stdout}${r.stderr}`)
  } finally {
    rmSync(empty, { recursive: true, force: true })
  }
})

test("a card line stays within the 400 code points the card reads, wait included", async () => {
  // scrub() caps the vendor's part at 400, and the wait was appended after
  // that — a long refusal beside a wait came out past the cap, on both the
  // 2xx-business-refusal path and the HTTP-error path.
  const p = await CodarPlugin()
  const long = "x".repeat(500)
  const read = (answer) =>
    withFetch({ "/v1/gettoken": { body: { code: 200, token: 100, agent_token: 0 } }, "/v1/daily-sign": answer }, async () => p.auth.checkin(auth))
  const body = await read({ body: { code: 429, message: long, data: { retry_after: 60 } } })
  assert.equal(body.outcome, "failed")
  assert.ok(body.message.length <= 400, `the wait fits inside the cap: ${body.message.length}`)
  assert.match(body.message, /1 分钟后可重试/, "and the wait is still said")
  // a failure word keeps the 400-beside-a-wait pair from settling the day
  const http = await read({ status: 400, body: { code: 400, message: long + "失败", data: { retry_after: 60 } } })
  assert.ok(http.message.length <= 400, `the HTTP path is capped too: ${http.message.length}`)
  assert.match(http.message, /1 分钟后可重试/)
})

test("a token split into short pieces still stops the generator", async () => {
  // The gate looked for 32-character windows of the token, so a gateway that
  // split it into four 25-character fields carried every piece into the
  // committed file while the gate stayed quiet. The windows are 12 characters
  // now, checked at every position.
  const key = mkToken({ username: "user_1", exp: Math.floor(Date.now() / 1000) + 86400 })
  const pieces = key.match(/.{1,25}/g)
  assert.ok(pieces.length >= 4, "the fixture splits into at least four pieces")
  const { exit, after, logs } = await genRun({
    body: { code: 200, data: pieces.map((p, i) => ({ id: `m${i}`, display_name: p, context_window: 1000 })) },
    token: key,
  })
  assert.equal(exit, 2, "a leak we cannot cut is a failed run")
  assert.equal(after, null, "nothing is written")
  assert.match(logs.join("\n"), /part of the account token/)
})

test("a token after a long name is cut before the name is truncated", async () => {
  // cleanText truncates a name to 120 characters; the token used to be cut
  // after that, so 80 characters of prose plus a token left the token's
  // 40-character prefix in the model list.
  const p = await CodarPlugin()
  const body = { code: 200, data: [{ id: "m", display_name: "x".repeat(80) + TOKEN, context_window: 1000 }] }
  const models = await withFetch({ "/v1/codar/models": { body } }, async () => p.provider.models({ models: {} }, { auth: { type: "api", key: TOKEN } }))
  assert.ok(models.m, "the record is still served")
  assert.ok(!JSON.stringify(models).includes(TOKEN.slice(0, 40)), "no fragment of the token survives")
  // A name carrying any part of the token is not served at all: it falls back
  // to its id, so nothing of the vendor's prose is left beside a cut.
  assert.equal(models.m.name, "m", "the name falls back to the id")
})

test("a config past the size cap is refused by both readers", async () => {
  const { mkdtempSync, writeFileSync: write } = await import("node:fs")
  const root = mkdtempSync(join(tmpdir(), "codar-big-"))
  try {
    const file = join(root, "config.json")
    write(file, JSON.stringify({ provider: { speedai: { token: TOKEN } }, pad: "x".repeat(1_100_000) }))
    const got = appToken(file)
    assert.match(got.error, /读不了|太大/, "the sign-in says it cannot read it")
    const outPath = join(root, "catalog.mjs")
    const logs = []
    const exit = await main({ argv: ["node", "scripts/catalog.mjs"], env: { CODAR_HOME: root }, out: outPath, log: { log: (m) => logs.push(String(m)), error: (m) => logs.push(String(m)) } })
    assert.equal(exit, 2, "and the generator refuses it the same way")
    assert.match(logs.join("\n"), /larger than 1 MiB/)
    assert.ok(!existsSync(outPath), "nothing is written")
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("a % in an argument is refused through the Windows shell", async () => {
  const { shellSafe } = await import("../scripts/tarball.mjs")
  assert.throws(() => shellSafe(["C:\\Temp%TEMP%\\x"], true), (e) => e.exitCode === 2, "cmd.exe would expand it; exit 2")
  assert.doesNotThrow(() => shellSafe(["C:\\Temp%TEMP%\\x"], false), "POSIX passes it untouched")
})

test("an expired second read is not the account's answer when the first read worked", async () => {
  // The first balance read proves the token; a 401 from the second endpoint
  // is that endpoint's refusal, not an expired sign-in. The card still draws
  // the general balance and leaves the agent figure unspecified.
  const p = await CodarPlugin()
  const u = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 300, agent_token: null } },
      "/v1/agent/balance": () => new Response(JSON.stringify({ code: 401, message: "Invalid token" }), { status: 200 }),
      "/v1/daily-sign/status": { body: { code: 200, data: { isSigned: true } } },
      "/api/codar/activities/mine": { body: { code: 200, data: [] } },
    },
    async () => p.auth.usage(auth),
  )
  assert.equal(u.error, undefined, "the card is still drawn")
  assert.equal(u.signIn, undefined, "and does not claim the sign-in expired")
  assert.ok(u.windows.some((w) => w.name === "点数余额"), "the general balance is drawn")

  // The same order with the sentence the 2026-12-31 re-review called the dangerous
  // one: the agent endpoint naming the token as invalid and asking for a sign-in.
  // Both balance roads send the same bearer to the same host, so a general read that
  // just answered 200 with a figure contradicts it, and signing in again produces the
  // same pair — the card keeps the number and does not claim the account is out. The
  // reading was tried both ways; this is the one that survived, now pinned for both
  // spellings of the refusal (a bare 401 above, the named-token sentence here).
  const named = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 300, agent_token: null } },
      "/v1/agent/balance": () =>
        new Response(JSON.stringify({ code: 401, message: "token_invalid, please sign in again" }), { status: 200 }),
      "/v1/daily-sign/status": { body: { code: 200, data: { isSigned: true } } },
      "/api/codar/activities/mine": { body: { code: 200, data: [] } },
    },
    async () => p.auth.usage(auth),
  )
  assert.equal(named.signIn, undefined, "the other road's words do not retire a credential this road just used")
  assert.match(named.balance, /300 点/, "and the figure that arrived is still drawn")
})

test("a credential pasted into the config table is not served as a model", async () => {
  // The vendor road has refused a credential-shaped id or name since 2026-12-20, and
  // the config hook has renamed a *name* that repeats the key since 2026-11-29. Neither
  // road asked the person's own file (2027-01-01 review): a token pasted into a model
  // field went into the host's table as an id and came back as a name, reaching the
  // card, `magpie models` and whatever the person pastes into an issue. The rename was
  // not the guard — it renames to `String(m.id ?? k)`, which is the same credential
  // when the id holds it.
  const p = await CodarPlugin()
  const jwt =
    "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJ1c2VybmFtZSI6ImZpeHR1cmUtdXNlciIsImV4cCI6OTk5OTk5OTk5OX0.aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
  const cfg = {
    provider: {
      codar: {
        models: {
          [jwt]: { id: jwt, name: jwt },
          "sk-ABCDEFGHIJKLMNOPQRSTUVWXYZ12": { id: "sk-ABCDEFGHIJKLMNOPQRSTUVWXYZ12", name: "my key" },
          "quiet-one": { id: "quiet-one", name: `called ${jwt.slice(0, 24)} in prose` },
          "keep-me": { id: "keep-me", name: "Kept" },
        },
      },
    },
  }
  const out = await p.config(cfg)
  const table = out.provider.codar.models
  assert.ok(table["keep-me"]?.name === "Kept", "the row a person meant is still a model")
  assert.equal(table[jwt], undefined, "a JWT is not a model id")
  assert.equal(table["sk-ABCDEFGHIJKLMNOPQRSTUVWXYZ12"], undefined, "nor is a pasted key")
  for (const [k, m] of Object.entries(table)) {
    assert.ok(!String(m?.name ?? "").includes("eyJhbGciOiJIUzI1NiIs"), `${k} carries a credential as its name`)
    assert.ok(!k.startsWith("sk-") && !k.includes("eyJ"), `${k} is a credential wearing a model id`)
  }
  assert.ok(Object.keys(table).length >= 24, "and the file costs a model, not the provider")

  // The re-review walked the two doors the shape gate left. A credential parked past
  // `catalogCredentialShaped`'s 8192-character reach is invisible to it — so the same
  // row is dropped on length, which is also the only honest reading of a 9 KB "name".
  const padded = "x".repeat(8300) + jwt
  const paddedOut = await p.config({ provider: { codar: { models: { [padded]: { id: padded, name: "padded" } } } } })
  assert.equal(paddedOut.provider.codar.models[padded], undefined, "a credential behind a wall of padding stayed served")
  // And the door this hook cannot close is written down where it can be found: an
  // *opaque* key has no shape, and the gate that could name it (`echoesKey` against the
  // account's current token) has no token here — the credential lives in
  // `plugin-auth.json`, which the host hands to the auth hooks, not to `config`.
  const opaque = "abcdefghijklmnopqrstuvwxyz0123456789abcd"
  const opaqueOut = await p.config({ provider: { codar: { models: { [opaque]: { id: opaque, name: "Opaque" } } } } })
  assert.ok(opaqueOut.provider.codar.models[opaque], "the known limit is a row, not a surprise")
  assert.equal(testables.catalogCredentialShaped(opaque), false, "because no shape in the file calls it a credential")
})

test("the shell guard is on the run path, not only on its helper", async () => {
  // shellSafe alone being correct does not stop run() from calling cmd.exe
  // with a %-carrying path; the guard has to sit on the path every command
  // takes.
  const { run } = await import("../scripts/tarball.mjs")
  // a program that exists: with the guard removed, `anything` failed anyway
  // (ENOENT is also exit 2), so the test could not tell the guard from a
  // missing binary. A real program would be spawned and the call would not
  // throw.
  assert.throws(() => run(process.execPath, ["a%b"], { throughShell: true }), (e) => e.exitCode === 2, "the guard runs before the spawn")
})

test("a denied claim is not settled by a wait, a success flag, or a bare 200", async () => {
  // The negation rule has to gate every road to a settled day: the wording,
  // the 400-beside-a-wait pair on both paths, and a bare code:200.
  const p = await CodarPlugin()
  const read = (answer) =>
    withFetch({ "/v1/gettoken": { body: { code: 200, token: 100, agent_token: 0 } }, "/v1/daily-sign": answer }, async () => p.auth.checkin(auth))
  const deny = "Already signed today? No, not yet"
  for (const [label, answer] of [
    ["a 2xx body beside a wait", { body: { code: 400, message: deny, data: { retry_after: 3600 } } }],
    ["an HTTP 400 beside a wait", { status: 400, body: { code: 400, message: deny, data: { retry_after: 3600 } } }],
    ["a bare code 200", { body: { code: 200, message: deny } }],
    ["a success flag", { body: { code: 200, success: true, message: deny, data: { retry_after: 3600 } } }],
  ]) {
    const r = await read(answer)
    assert.equal(r.outcome, "failed", `${label} is not a claim`)
  }
  // an explicit success:false still beats the 400-beside-a-wait pair after the
  // request threw
  const refused = await read({ status: 400, body: { code: 400, success: false, message: "请稍后再试", data: { retry_after: 60 } } })
  assert.equal(refused.outcome, "failed", "success:false wins over the pair")
})

test("a dash ends the aside after a success word, and a next-sentence No must deny", async () => {
  const p = await CodarPlugin()
  const read = (answer) =>
    withFetch({ "/v1/gettoken": { body: { code: 200, token: 100, agent_token: 0 } }, "/v1/daily-sign": answer }, async () => p.auth.checkin(auth))
  for (const message of ["Check-in successful - no points were added", "Check-in successful — no points were added"]) {
    const r = await read({ body: { code: 200, message } })
    assert.equal(r.outcome, "claimed", `${message} is a claim with an aside`)
  }
  const done = await read({ body: { code: 400, message: "Already signed today. No further action needed." } })
  assert.equal(done.outcome, "done", "a following sentence that does not deny the state is not a negation")
})

test("a token split into pieces shorter than the window still stops the generator", async () => {
  // cutKey sees no folded separators and each field is shorter than one
  // window; only reassembling the pieces — each record's own strings, and
  // each property's strings across the answer — finds the token in order.
  const key = mkToken({ username: "user_1", exp: Math.floor(Date.now() / 1000) + 86400 })
  const pieces = key.match(/.{1,11}/g)
  assert.ok(pieces.length >= 8, "the fixture splits into many short pieces")
  const { exit, after, logs } = await genRun({
    body: { code: 200, data: pieces.map((p, i) => ({ id: `m${i}`, display_name: p, context_window: 1000 })) },
    token: key,
  })
  assert.equal(exit, 2, "the reassembled token is a leak we cannot cut")
  assert.equal(after, null, "nothing is written")
  assert.match(logs.join("\n"), /part of the account token/)
})

test("a refused answer is reported by its status, not as a failed fetch", async () => {
  // The body used to be read before res.ok, so on a runtime whose stream
  // throws for a non-2xx status the run said "could not be read ... this is a
  // failed fetch" over a vendor that simply refused.
  const { mkdtempSync, writeFileSync: write } = await import("node:fs")
  const root = mkdtempSync(join(tmpdir(), "codar-refused-"))
  write(join(root, "config.json"), JSON.stringify({ provider: { speedai: { token: mkToken({ username: "user_1", exp: Math.floor(Date.now() / 1000) + 86400 }) } } }))
  const bodies = []
  const exit = await main({
    argv: ["node", "scripts/catalog.mjs"],
    env: { CODAR_HOME: root },
    out: join(root, "catalog.mjs"),
    log: { log: (m) => bodies.push(String(m)), error: (m) => bodies.push(String(m)) },
    fetchImpl: async () => new Response(new ReadableStream({ start(c) { c.error(new Error("stream refused")) } }), { status: 500 }),
  })
  rmSync(root, { recursive: true, force: true })
  assert.equal(exit, 2)
  assert.match(bodies.join("\n"), /HTTP 500/, `the status is said: ${bodies.join(" | ")}`)
  assert.doesNotMatch(bodies.join("\n"), /could not be read/, "not a failed fetch")
})

test("a catalog refusal stated on the nested catalog, or wrapped in data, is no list", () => {
  const rows = [{ id: "m", display_name: "M", context_window: 1000, protocol: { type: "openai_chat_completions" } }]
  assert.equal(catalogOf({ catalog: { success: false, data: rows } }), null, "catalog.success:false is a refusal")
  // a wrapped refusal names its code inside `data`, which is then not a list
  // at all: the array check refuses it before any gate on the code.
  assert.equal(catalogOf({ code: 200, data: { code: "503", message: "maintenance", data: rows } }), null, "a wrapped refusal is not a list")
  assert.equal(catalogOf({ data: { code: 503, data: rows } }), null, "same, without a top-level code")
  assert.equal(catalogOf({ data: rows })?.length, 1, "a plain list is still read")
})

test("a protocol named with a non-string type is not read as chat", () => {
  assert.equal(protocolOf({ protocol: { type: 1 } }), "", "a named but unreadable type is not chat")
  assert.equal(protocolOf({ protocol: { type: {} } }), "")
  assert.equal(protocolOf({ protocol: 1 }), "")
  assert.equal(protocolOf({ protocol: {} }), "openai_chat_completions", "an empty object states none")
  assert.equal(protocolOf({}), "openai_chat_completions")
})

test("an activity id longer than the card's clean cannot leak the token's head", async () => {
  // cleanText truncates a vendor string to 120 characters, and the token used
  // to be cut after that: a 134-character token left 120 of its characters on
  // the card. The raw id is cut first now, and only the two ids a window names
  // are cleaned at all.
  const token = mkToken({ username: "user_1", sub: "x".repeat(120), exp: Math.floor(Date.now() / 1000) + 86400 })
  assert.ok(token.length > 120, "the fixture token is past the clean's cut")
  const p = await CodarPlugin()
  const until = Math.floor(Date.now() / 1000) + 3600
  const u = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 300, agent_token: 0 } },
      "/v1/agent/balance": { body: { data: { agent_balance: 0 } } },
      "/v1/daily-sign/status": { body: { code: 200, data: { isSigned: true } } },
      "/api/codar/activities/mine": {
        body: { code: 200, data: [{ free_until: until, remaining_quota: null, model_ids: [LISTED_ID, token, "third", "fourth"] }] },
      },
    },
    async () => p.auth.usage(async () => ({ type: "api", key: token })),
  )
  for (const n of [12, 40, 120, token.length]) assert.ok(!u.windows.some((w) => (w.name ?? "").includes(token.slice(0, n))), `no ${n}-character prefix of the token reaches the card`)
  const name = u.windows.find((w) => w.name?.startsWith("免费模型"))?.name ?? ""
  assert.ok(name.includes(`免费模型 · ${LISTED_ID}`), "the real ids are named")
  assert.match(name, /等 4 个/, "and the count is of the vendor's own list")
  assert.doesNotMatch(name, /third/, "only the two a window can show are spelled out")
})

test("a restriction spelled only in the words beside a 403 is not an expiry", async () => {
  // The 401/403 branch used to discard the vendor's words, so a restriction
  // written in `message` said "sign in again" and marked the account expired.
  const p = await CodarPlugin()
  const u = await withFetch(
    {
      "/v1/gettoken": () => new Response(JSON.stringify({ code: 403, message: "api access is restricted for this account" }), { status: 200 }),
      "/v1/agent/balance": { body: { data: { agent_balance: 0 } } },
      "/v1/daily-sign/status": { body: { code: 200, data: { isSigned: true } } },
      "/api/codar/activities/mine": { body: { code: 200, data: [] } },
    },
    async () => p.auth.usage(auth),
  )
  assert.match(u.error ?? "", /受限/, "the restriction is said")
  assert.equal(u.signIn, "", "and magpie does not mark it expired")
})

test("the separator normalization spares ordinary prose with combining marks", () => {
  const text = "खाता नहीं मिला: कृपया पुनः प्रयास करें"
  assert.equal(scrubLine(text, ""), text, "a message in Devanagari survives unchanged")
  const thai = "ไม่พบบัญชี กรุณาลองใหม่"
  assert.equal(scrubLine(thai, ""), thai, "and Thai")
  assert.equal(scrubLine("café closed", ""), "café closed", "a decomposed accent is kept")
  // ... while a credential folded at a mark is still reassembled for the cut
  const folded = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0" + String.fromCharCode(0x20dd) + ".c2lnbmF0dXJlLWhlcmU"
  const out = scrubLine(`the server said ${folded} back`, "")
  assert.ok(!out.includes("c2lnbmF0dXJl"), `the folded token is still cut: ${out}`)
})

test("a claim that states the next window carries until, like the day's answer", async () => {
  // The README promises the check-in answer carries until so magpie re-asks
  // exactly when the next claim opens; the claimed branch used to drop the
  // seconds the vendor stated beside the success.
  const p = await CodarPlugin()
  const before = Date.now()
  const r = await withFetch(
    { "/v1/gettoken": { body: { code: 200, token: 100, agent_token: 0 } }, "/v1/daily-sign": { body: { code: 200, message: "领取成功", data: { retry_after: 86400 } } } },
    async () => p.auth.checkin(auth),
  )
  assert.equal(r.outcome, "claimed")
  assert.ok(r.until >= before + 86_400_000 - 5_000 && r.until <= Date.now() + 86_400_000, `until is the stated window: ${r.until}`)
  // and a claim that states no window carries none rather than a made-up one
  const bare = await withFetch(
    { "/v1/gettoken": { body: { code: 200, token: 100, agent_token: 0 } }, "/v1/daily-sign": { body: { code: 200, message: "领取成功" } } },
    async () => p.auth.checkin(auth),
  )
  assert.equal(bare.until, undefined, "no window stated, none invented")
})

test("the check-in answer's keys are the ones the host reads", async () => {
  // host.js's checkinOf keeps outcome, credit, streak, message and until; a
  // rename of any one of them would leave the suite green.
  const p = await CodarPlugin()
  const r = await withFetch(
    { "/v1/gettoken": { body: { code: 200, token: 100, agent_token: 0 } }, "/v1/daily-sign": { body: { code: 200, message: "领取成功", data: { retry_after: 3600 } } } },
    async () => p.auth.checkin(auth),
  )
  for (const key of Object.keys(r)) assert.ok(["outcome", "credit", "streak", "message", "until"].includes(key), `unknown key ${key}`)
  assert.ok(["claimed", "done", "failed"].includes(r.outcome))
  // Presence, not just "no unknown keys": forbidding extras alone let a mutant
  // drop `until` from a claimed answer and stay green (2026-12-12 review), and
  // `until` is the field the host re-asks on.
  for (const key of ["outcome", "message", "until"]) assert.ok(key in r, `the host reads ${key} and the answer has no such key`)
  assert.equal(typeof r.until, "number", "the stated window is a number")
})

test("the body's wait wins over the header's, on both the 2xx and the error path", async () => {
  // Both waits are read; when both are present the business layer's own
  // number is the one stated. Nothing pinned the precedence, so a swap went
  // unnoticed.
  const p = await CodarPlugin()
  const read = (answer) =>
    withFetch({ "/v1/gettoken": { body: { code: 200, token: 100, agent_token: 0 } }, "/v1/daily-sign": answer }, async () => p.auth.checkin(auth))
  // withFetch serves an answer object through the JSON path (which drops
  // custom headers), so the header form is a Response-returning function.
  const withHeader = (status, payload) => () =>
    new Response(JSON.stringify(payload), { status, headers: { "Content-Type": "application/json", "retry-after": "3600" } })
  const body = await read(withHeader(200, { code: 429, message: "too many requests", data: { retry_after: 60 } }))
  assert.equal(body.outcome, "failed")
  assert.match(body.message, /1 分钟后可重试/, `the body's wait is stated: ${body.message}`)
  assert.doesNotMatch(body.message, /1 小时/, "not the header's")
  const http = await read(withHeader(429, { code: 429, message: "触发风控", data: { retry_after: 120 } }))
  assert.match(http.message, /2 分钟后可重试/, `and on the error path too: ${http.message}`)
})

test("an already-claimed statement is read whatever code the error carried", async () => {
  // claimStated counts 400, 200 and "no code"; every test used 400.
  const p = await CodarPlugin()
  const read = (answer) =>
    withFetch({ "/v1/gettoken": { body: { code: 200, token: 100, agent_token: 0 } }, "/v1/daily-sign": answer }, async () => p.auth.checkin(auth))
  for (const [label, answer] of [
    ["a 200 business code", { status: 500, body: { code: 200, message: "24小时内仅可领取一次", data: { retry_after: 3600 } } }],
    ["no code at all", { status: 503, body: { message: "24小时内仅可领取一次", data: { retry_after: 3600 } } }],
  ]) {
    const r = await read(answer)
    assert.equal(r.outcome, "done", `${label} still names the day's claim`)
    assert.ok(r.until > Date.now(), "with the wait it stated")
  }
  const failed = await read({ status: 500, body: { code: 500, message: "24小时内仅可领取一次", data: { retry_after: 3600 } } })
  assert.equal(failed.outcome, "failed", "a 500 quoting the words is a server failure, not the day's claim")
})

test("the card's cap counts code points, not UTF-16 units", async () => {
  // A message of CJK beside a wait: cutting by .length would keep half again
  // as many characters as the host keeps.
  const p = await CodarPlugin()
  const long = "签到失败，请稍后重试。".repeat(60)
  const r = await withFetch(
    { "/v1/gettoken": { body: { code: 200, token: 100, agent_token: 0 } }, "/v1/daily-sign": { body: { code: 429, message: long, data: { retry_after: 60 } } } },
    async () => p.auth.checkin(auth),
  )
  assert.ok([...r.message].length <= 300, `the host keeps at most 300 code points: ${[...r.message].length}`)
  assert.match(r.message, /1 分钟后可重试/)
})

test("an activity with a huge model_ids list costs the card no more than it shows", async () => {
  // Only the two ids a window names are cleaned; the rest is counted. Without
  // the bound the whole array was cleaned and cut, linearly in a vendor-huge
  // answer.
  const p = await CodarPlugin()
  const ids = Array.from({ length: 200_000 }, (_, i) => `model-${i}`)
  const until = Math.floor(Date.now() / 1000) + 3600
  const started = Date.now()
  const u = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 300, agent_token: 0 } },
      "/v1/agent/balance": { body: { data: { agent_balance: 0 } } },
      "/v1/daily-sign/status": { body: { code: 200, data: { isSigned: true } } },
      "/api/codar/activities/mine": { body: { code: 200, data: [{ free_until: until, remaining_quota: null, model_ids: ids }] } },
    },
    async () => p.auth.usage(auth),
  )
  const name = u.windows.find((w) => w.name?.startsWith("免费模型"))?.name ?? ""
  assert.match(name, /免费模型 · model-0、model-1 等 200000 个/, `only what a window shows: ${name}`)
  assert.ok(Date.now() - started < 5000, "and the hook stays well inside its budget")
})

test("scrubbing an 8 MB answer stays linear", async () => {
  // The whole-text key cut is what bounds the leak; a bound on its cost keeps
  // a future change from making it quadratic.
  const big = "lorem ipsum dolor sit amet ".repeat(300_000)
  const started = Date.now()
  scrubLine(big, TOKEN)
  assert.ok(Date.now() - started < 5000, `8 MB stays linear: ${Date.now() - started} ms`)
})

test("a vendor model named __proto__ never becomes the model map's prototype", async () => {
  // The live hook's noMagicKeys is the sibling of the config hook's, covered
  // only by reading until now.
  const p = await CodarPlugin()
  const body = { code: 200, data: [{ id: "__proto__", display_name: "Proto", context_window: 1000 }, { id: "ok", display_name: "OK", context_window: 1000 }] }
  const models = await withFetch({ "/v1/codar/models": { body } }, async () => p.provider.models({ models: {} }, { auth: { type: "api", key: TOKEN } }))
  assert.equal({}.polluted, undefined, "the prototype is untouched")
  assert.ok(Object.hasOwn(models, "ok"), "the real record is there")
  assert.ok(!Object.hasOwn(models, "__proto__"), "and the magic key is not an own key the host would assign through")
  assert.equal(Object.getPrototypeOf(models), Object.prototype, "the map is a plain object")
})

test("a pack that writes no tarball is exit 2, not a failed suite", async () => {
  const { tarballOf } = await import("../scripts/tarball.mjs")
  const { mkdtempSync } = await import("node:fs")
  const dir = mkdtempSync(join(tmpdir(), "codar-notgz-"))
  try {
    assert.throws(() => tarballOf(dir), (e) => e.exitCode === 2, "nothing to run is ask-again")
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("English success rate is not a success word either", async () => {

  // matched "success rate", and a code-less answer saying only that was read
  // as a claim.
  const p = await CodarPlugin()
  for (const message of ["Check-in success rate 95%", "Your success rate is low"]) {
    const r = await withFetch({ "/v1/gettoken": { body: { code: 200, token: 100, agent_token: 0 } }, "/v1/daily-sign": { body: { message } } }, async () => p.auth.checkin(auth))
    assert.equal(r.outcome, "failed", `${message} says nothing about this attempt`)
  }
})

test("the Chinese 'today already signed' wordings are the day claimed", async () => {

  // (it is a claim) nor none of the window wordings, so the day was reported
  // as a fresh claim and the credit was read off a settled day.
  const p = await CodarPlugin()
  for (const message of ["今日已签到", "已经签到过了", "今日已领取", "已签到，请勿重复签到", "每天限领一次"]) {
    const r = await withFetch({ "/v1/gettoken": { body: { code: 200, token: 100, agent_token: 0 } }, "/v1/daily-sign": { body: { message } } }, async () => p.auth.checkin(auth))
    assert.equal(r.outcome, "done", `${message} is the day already claimed`)
  }
  // a past day's statement is not today's: only a day qualifier or the
// the vendor's words form settles the day
  const yesterday = await withFetch({ "/v1/gettoken": { body: { code: 200, token: 100, agent_token: 0 } }, "/v1/daily-sign": { body: { code: 200, message: "昨日已签到" } } }, async () => p.auth.checkin(auth))
  assert.equal(yesterday.outcome, "claimed", "yesterday's claim is not today's")
})

test("the next-sentence denial must deny the state, not merely open with 'not yet'", async () => {

  // there is no other problem: both are notes after a statement of the day,
  // and reading them as denials made a settled day a failure.
  const p = await CodarPlugin()
  const read = (message) =>
    withFetch({ "/v1/gettoken": { body: { code: 200, token: 100, agent_token: 0 } }, "/v1/daily-sign": { body: { code: 400, message, data: { retry_after: 3600 } } } }, async () => p.auth.checkin(auth))
  for (const message of ["Already signed today. Not yet credited.", "24小时内仅可领取一次。没有其他问题"]) {
    const r = await read(message)
    assert.equal(r.outcome, "done", `${message} is the day claimed with a note, not a denial`)
  }
})

test("'no errors' is a denial in the English spellings the veto reads", async () => {
  // The failure word after a success word ("successful without errors") was
  // read as a veto: the denial list knew the Chinese forms and "No errors" at
  // the front only.
  const p = await CodarPlugin()
  for (const message of ["Check-in succeeded with no errors", "Check-in successful without errors", "签到成功，未发现异常", "签到成功，无任何异常"]) {
    const r = await withFetch({ "/v1/gettoken": { body: { code: 200, token: 100, agent_token: 0 } }, "/v1/daily-sign": { body: { code: 200, message } } }, async () => p.auth.checkin(auth))
    assert.equal(r.outcome, "claimed", `${message} is a success with a denial aside`)
  }
})

test("a top-level retry_after is the wait on the 2xx path too", async () => {
  // The HTTP-error path's message read the body's top-level retry_after;
  // the 2xx path decided `done` from data.retry_after and the header only,
  // so a claimed day with its wait at the top level fell to the 30-minute
  // shelf.
  const p = await CodarPlugin()
  const r = await withFetch({ "/v1/gettoken": { body: { code: 200, token: 100, agent_token: 0 } }, "/v1/daily-sign": { body: { code: 400, message: "24小时内仅可领取一次", retry_after: 82800 } } }, async () => p.auth.checkin(auth))
  assert.equal(r.outcome, "done")
  assert.ok(r.until - Date.now() > 20 * 3600 * 1000, `the 23 hours it stated reach the card: ${(r.until - Date.now()) / 1000}`)
  // the same statement on an HTTP refusal: the catch re-reads the body's wait
  // to decide the day and to report when it opens again.
  const failed = await withFetch({ "/v1/gettoken": { body: { code: 200, token: 100, agent_token: 0 } }, "/v1/daily-sign": () => new Response(JSON.stringify({ code: 400, message: "24小时内仅可领取一次", retry_after: 82800 }), { status: 500 }) }, async () => p.auth.checkin(auth))
  assert.equal(failed.outcome, "done")
  assert.ok(failed.until - Date.now() > 20 * 3600 * 1000, "the HTTP refusal's stated wait is the until too")
})

test("a 400 beside a wait whose words say failure is not the day claimed", async () => {
  // The 400-beside-a-wait pair was documented to need "no failure words"; the
  // words for a gateway or server failure were not among them, so "Internal
  // Server Error" next to a wait settled the day.
  const p = await CodarPlugin()
  for (const message of ["请稍后再试", "Internal Server Error", "<html>502 Bad Gateway</html>", "请求超时", "Bad Gateway"]) {
    const r = await withFetch({ "/v1/gettoken": { body: { code: 200, token: 100, agent_token: 0 } }, "/v1/daily-sign": { body: { code: 400, message, data: { retry_after: 300 } } } }, async () => p.auth.checkin(auth))
    assert.equal(r.outcome, "failed", `${message} is a failure with a wait`)
  }
})

test("this attempt's success beside a 400 is this attempt's claim", async () => {
// the vendor's words is a claim with the rule appended; the
  // numeric refusal gate ran before the success word and reported a failure
  // that cost the credit.
  const p = await CodarPlugin()
  const r = await withFetch({ "/v1/gettoken": { body: { code: 200, token: 100, agent_token: 0 } }, "/v1/daily-sign": { body: { code: 400, message: "领取成功，24小时内仅可领取一次" } } }, async () => p.auth.checkin(auth))
  assert.equal(r.outcome, "claimed", "the success word decides")
})

test("a refusal wrapped in data is a refusal on every reader", async () => {
  // {data:{code:401,…}} and {data:{success:false,…}} are the same statements
  // one level in; the gates ran on the envelope only and the balances were
// read out of the wrapper, so a refusal became the vendor's words.
  const p = await CodarPlugin()
  const read = (gettoken, agent = { code: 200, balance: 0 }) =>
    withFetch(
      { "/v1/gettoken": { body: gettoken }, "/v1/agent/balance": { body: agent }, "/v1/daily-sign/status": { body: { code: 200, data: { isSigned: false } } }, "/api/codar/activities/mine": { body: { code: 200, data: [] } } },
      async () => p.auth.usage(auth),
    )
  const expired = await read({ data: { code: 401, message: "Invalid token", token: 0, agent_token: 0 } })
  assert.match(expired.error ?? "", /登录已过期/)
  const refused = await read({ data: { success: false, token: 0, agent_token: 0 } })
  assert.ok(!refused.windows.some((w) => w.name === "点数余额"), `success:false in the wrapper is not a 0 balance: ${JSON.stringify(refused)}`)
  assert.ok(!String(refused.balance ?? "").includes("0 点 ·"), "and no wallet row is drawn from it")
  const busy = await read({ data: { code: 500, message: "busy", token: 0 } }, { code: 200, balance: 7 })
  assert.equal(busy.balance, "Agent 7 点 可用", "the refused general read leaves the agent figure, not a 0")
  const agentRefused = await read({ code: 200, token: 300, agent_token: null }, { data: { code: 401, agent_balance: 0 } })
  assert.equal(agentRefused.balance, "300 点 可用", "a refused agent read is unspecified, not 0")
  const restricted = await read({ data: { error: { code: "account_restricted" }, token: 0, agent_token: 0 } })
  assert.match(restricted.error ?? "", /account_restricted/)
})

test("a status read wrapped in a refusal draws no check-in row, and neither does a wrapped refusal's activity list", async () => {
  const p = await CodarPlugin()
  const until = Math.floor(Date.now() / 1000) + 3600
  for (const status of [{ data: { code: 500, message: "busy", isSigned: false, retry_after: 3600 } }, { data: { success: false, isSigned: true } }]) {
    const u = await withFetch(
      {
        "/v1/gettoken": { body: { code: 200, token: 300, agent_token: 0 } },
        "/v1/agent/balance": { body: { code: 200, balance: 0 } },
        "/v1/daily-sign/status": { body: status },
        "/api/codar/activities/mine": { body: { code: 200, data: {} } },
      },
      async () => p.auth.usage(auth),
    )
    assert.ok(!u.windows.some((w) => w.name === "每日签到"), `a refused status draws no row: ${JSON.stringify(status)}`)
  }
  const u = await withFetch(
    { "/v1/gettoken": { body: { code: 200, token: 300, agent_token: 0 } }, "/api/codar/activities/mine": { body: { code: 200, data: { code: 503, message: "maintenance", data: [{ free_until: until, remaining_quota: null, model_ids: ["m"] }] } } } },
    async () => p.auth.usage(auth),
  )
  assert.ok(!u.windows.some((w) => w.name.startsWith("免费模型")), "a refusal's stale list is not running activities")
  // the reader itself, on a wrapped refusal that carries the stale list
  assert.deepEqual(runningActivities({ data: { code: 503, data: [{ free_until: until, remaining_quota: null, model_ids: ["m"] }] } }), [], "a wrapped refusal is no list")
  assert.deepEqual(runningActivities({ data: { success: false, data: [{ free_until: until, remaining_quota: null, model_ids: ["m"] }] } }), [], "and neither is its success:false")
})

test("--check folds a token wrapped with literal escapes in the old file", async () => {
  // wrapped every 12 characters: every run is under the shape rules' floors,
  // so only the literal-escape fold brings the pieces back together for them.
  const wrapped = TOKEN.replace(/(.{12})/g, "$1\\n")
  const seeded = render(sortRows([{ id: "x", name: wrapped, context: 1000, maxOutput: 0, input: ["text"], output: ["text"], protocol: "openai_chat_completions", reasoning: false }]))
  const { exit, logs } = await genRun({ body: { code: 200, data: [{ id: "x", display_name: "fresh", context_window: 1000 }] }, seeded, argv: ["--check"] })
  assert.equal(exit, 1)
  // The line is read as it reaches a terminal: literal escapes come off, and
  // then no 8-character window of the token may survive anywhere in it. With
  // the fold the whole credential is one shape match; without it, every piece
  // between the escapes stays.
  const unfolded = logs.join("\n").replace(/\\+[nrt]/g, " ")
  const flat = unfolded.replace(/\s+/g, "")
  let leaked = false
  for (let i = 0; i + 8 <= TOKEN.length; i++) if (flat.includes(TOKEN.slice(i, i + 8))) leaked = true
  assert.equal(leaked, false, `no window of the token survives: ${unfolded}`)
})

test("a string business code on the catalog is a refusal, live and in the generator", async () => {
  const rows = [{ id: "stale", display_name: "S", context_window: 1000 }]
  assert.equal(catalogOf({ code: "account_restricted", data: rows }), null, "a code in words is no list")
  assert.equal(catalogOf({ catalog: { code: "account_restricted", data: rows } }), null, "nor on the nested catalog")
  const p = await CodarPlugin()
  const models = await withFetch({ "/v1/codar/models": { body: { code: "account_restricted", data: rows } } }, async () => p.provider.models({ models: {} }, { auth: { type: "api", key: TOKEN } }))
  assert.equal(models[Symbol.for("magpie.fellBack")], true, "the live list falls back")
  assert.ok(!Object.hasOwn(models, "stale"))
  const write = await genRun({ body: { code: "account_restricted", data: rows } })
  assert.equal(write.exit, 2, "the generator refuses it as a read failure")
  assert.equal(write.after, null, "and writes nothing")
})

test("a name that is a piece of the token is not served, and an id is judged on its raw text", async () => {
  // A single field holding 20 characters of the token is shorter than any
  // reassembly and not the whole token: only the per-field fragment check
  // sees it. The id's check is on the raw id: cleaned != raw is the record's
  // own id needing repair, which drops it, not renames it.
  const piece = TOKEN.slice(5, 25)
  const p = await CodarPlugin()
  const models = await withFetch({ "/v1/codar/models": { body: { code: 200, data: [{ id: "m", display_name: piece, context_window: 1000 }] } } }, async () => p.provider.models({ models: {} }, { auth: { type: "api", key: TOKEN } }))
  assert.equal(models.m.name, "m", "a fragment is not a name, the id stands in")
  const dropped = catalogOf({ code: 200, data: [{ id: `model-${TOKEN}`, display_name: "L", context_window: 1000 }, { id: "ok", display_name: "OK", context_window: 1000 }] }, TOKEN)
  assert.deepEqual(dropped.map((r) => r.id), ["ok"], "an id the cut changes is dropped, the clean record stays")
  // the folded shape: no 8-character run of the token is contiguous, so only
  // the raw-id comparison sees that the cut renamed this id
  const folded = `m-${[...TOKEN].join(" ")}`
  const renamed = catalogOf({ code: 200, data: [{ id: folded, display_name: "F", context_window: 1000 }, { id: "ok", display_name: "OK", context_window: 1000 }] }, TOKEN)
  assert.deepEqual(renamed.map((r) => r.id), ["ok"], "an id the folded cut renames is dropped too")
})

test("a model name that reassembles this account's token is not served", async () => {
  // The whole-token cut sees nothing in a split; each field is still a long
  // run of the credential, and the fields next to each other are the token.
  const p = await CodarPlugin()
  const pieces = TOKEN.match(/.{1,20}/g)
  const body = { code: 200, data: pieces.map((piece, i) => ({ id: `safe-${i}`, display_name: piece, context_window: 1000 })) }
  const models = await withFetch({ "/v1/codar/models": { body } }, async () => p.provider.models({ models: {} }, { auth: { type: "api", key: TOKEN } }))
  assert.ok(!JSON.stringify(models).includes(TOKEN))
  const rebuilt = pieces.map((_, i) => models[`safe-${i}`]?.name).join(".")
  assert.notEqual(rebuilt, TOKEN, "the pieces do not reassemble the token")
  assert.equal(echoesKey(TOKEN.slice(10, 40), TOKEN), true, "and a run of the token is what echoesKey sees")
})

test("model ids split across the activity name do not carry the token onto the card", async () => {
  const p = await CodarPlugin()
  const half = Math.floor(TOKEN.length / 2)
  const until = Math.floor(Date.now() / 1000) + 3600
  const u = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 300, agent_token: 0 } },
      "/api/codar/activities/mine": { body: { code: 200, data: [{ free_until: until, remaining_quota: null, model_ids: [TOKEN.slice(0, half), TOKEN.slice(half)] }] } },
    },
    async () => p.auth.usage(auth),
  )
  const name = u.windows.find((w) => w.name.startsWith("免费模型"))?.name ?? ""
  assert.equal(name.replace(/^免费模型 · /, "").replace("、", ""), "……", `a fragment is not a model name: ${name}`)
})

test("a token split across several activities stops before the card", async () => {
  // The per-activity read only sees what one activity's ids spell. Spread
  // over enough activities, each holding a couple of characters, no single
  // join is long enough to match — and the card, read in activity order,
  // spelled the whole token. The ids of every activity the card can show are
  // read as one list, and a hit names no model at all.
  const p = await CodarPlugin()
  const until = Math.floor(Date.now() / 1000) + 3600
  // Two characters a piece: no piece carries the `eyJ` head the shape rules
  // cut, and 20 activities hold the whole 80-character token in order.
  const pieces = TOKEN.match(/[\s\S]{1,2}/g)
  const acts = []
  for (let i = 0; i < pieces.length; i += 2) acts.push({ free_until: until, remaining_quota: null, model_ids: pieces.slice(i, i + 2) })
  const u = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 300, agent_token: 0 } },
      "/api/codar/activities/mine": { body: { code: 200, data: acts } },
    },
    async () => p.auth.usage(auth),
  )
  const names = u.windows.filter((w) => w.name.startsWith("免费模型")).map((w) => w.name)
  assert.ok(names.length > 1, "the activities are still reported")
  const spelled = names.map((n) => n.replace(/^免费模型 · /, "").replace(/ 等 \d+ 个$/, "")).join("").replace(/、/g, "")
  assert.notEqual(spelled, TOKEN, "the names in activity order are not the token")
  assert.ok(!spelled.includes(TOKEN.slice(0, 16)), `no run of the token survives: ${spelled.slice(0, 40)}`)
})

test("the generator's leak gate catches eight-character pieces wherever they sit", async () => {
  // Pieces of exactly one eight-character window, alternating between id and
  // display_name with a numbered filler beside each: no two pieces are
  // adjacent in any order join, and each piece is one window.
  const key = mkToken({ username: "user_1", exp: Math.floor(Date.now() / 1000) + 86400 })
  const chunks = key.match(/[\s\S]{1,8}/g).filter((c) => c.length === 8)
  const rows = chunks.map((piece, i) => (i % 2 === 0 ? { id: piece, display_name: `--part-${i}`, context_window: 1000 } : { id: `--part-${i}`, display_name: piece, context_window: 1000 }))
  const { exit, after } = await genRun({ body: { code: 200, data: rows }, token: key })
  assert.equal(exit, 2, "a piece of one window is still the token")
  assert.equal(after, null)
})

test("the generator's leak gate sees the order the committed file carries", async () => {
  // Pieces under one window, one per record, ids sorting in token order, the
  // vendor's array reversed: the vendor-order joins walk it backwards, and
  // only the file-order reassembly sees it.
  const key = mkToken({ username: "user_1", exp: Math.floor(Date.now() / 1000) + 86400 })
  // pieces under one window: only two of them next to each other in the file
  // make a window, and the vendor's array runs backwards.
  const pieces = key.match(/[\s\S]{1,6}/g)
  const rows = pieces.map((p, i) => ({ id: `a${String(i).padStart(2, "0")}`, display_name: p, context_window: 1000 })).reverse()
  const { exit, after, logs } = await genRun({ body: { code: 200, data: rows }, token: key })
  assert.equal(exit, 2, "the token reassembled in file order is a leak")
  assert.equal(after, null, "nothing is written")
  assert.match(logs.join("\n"), /part of the account token/)
})

test("the leak gate runs before the diagnostic that names ids", async () => {
  // The windowless diagnostic printed the first three ids. With the token's
  // three segments as those ids, the whole credential reached stderr before
  // the leak gate had a chance to see the reassembly.
  const key = mkToken({ username: "user_1", exp: Math.floor(Date.now() / 1000) + 86400 })
  const { exit, logs } = await genRun({ body: { code: 200, data: key.split(".").map((piece) => ({ id: piece, context_window: 0 })) }, token: key })
  assert.equal(exit, 2)
  assert.match(logs.join("\n"), /part of the account token/, "the gate answers, not the diagnostic")
  assert.equal(logs.join("\n").includes(key.split(".")[0]), false, "the segments are not echoed")
})

test("the windowless diagnostic hides a credential-shaped id", async () => {
  const key = mkToken({ username: "user_1", exp: Math.floor(Date.now() / 1000) + 86400 })
  // a credential the shape rules know, which shares no window with this token
  const shaped = "Qz7vc4ndj2m8p1r6s9t3u5w0xe"
  const { exit, logs } = await genRun({ body: { code: 200, data: [{ id: shaped, display_name: "A", context_window: 0 }, { id: "plain", display_name: "B", context_window: 0 }] }, token: key })
  assert.equal(exit, 2, "no context window is a read we refuse")
  assert.equal(logs.join("\n").includes(shaped), false, "the credential-shaped id is hidden")
  assert.match(logs.join("\n"), /plain/, "an ordinary id is still named")
})

test("--check scrubs a stale credential out of the old file by its shape", async () => {
  // The line printed the old record cut only by the current token; a JWT from
  // an earlier sign-in is not this token and went to the terminal verbatim.
  const stale = mkToken({ username: "old_user", exp: 1 })
  const seeded = render(sortRows([{ id: "x", name: `key=${stale}`, context: 1000, maxOutput: 0, input: ["text"], output: ["text"], protocol: "openai_chat_completions", reasoning: false }]))
  const { exit, logs } = await genRun({ body: { code: 200, data: [{ id: "x", display_name: "fresh", context_window: 1000 }] }, seeded, argv: ["--check"] })
  assert.equal(exit, 1)
  assert.equal(logs.join("\n").includes(stale), false, `the old credential is not printed: ${logs.join("\n")}`)
  assert.match(logs.join("\n"), /changed: x/, "the change is still named")
})

test("a credential-shaped CODAR_HOME segment is not said in a sign-in error", async () => {
  const real = process.env.CODAR_HOME
  const p = await CodarPlugin()
  const read = p.auth.methods.find((m) => m.label === "科搭令牌（留空读本机）")
  try {
    process.env.CODAR_HOME = `/nonexistent/${TOKEN}`
    const got = await read.authorize()
    assert.equal(got.type, "failed")
    assert.equal(String(got.error).includes(TOKEN), false, got.error)
  } finally {
    if (real === undefined) delete process.env.CODAR_HOME
    else process.env.CODAR_HOME = real
  }
})

test("the models hook hands back model records only", async () => {
  // One null or string entry in the host's model maps is what the config hook
  // already drops; the models hook passed them through to the host.
  const p = await CodarPlugin()
  const table = { models: { good: { id: "good" }, bad: null, str: "x", num: 5 } }
  const models = await withFetch({ "/v1/codar/models": { body: { code: 500 } } }, async () => p.provider.models(table, { auth: { type: "api", key: TOKEN } }))
  // The fallback is the table the host handed in, unchanged (see the fallback
  // test above): the host keeps the list it had, so the entries it built are
  // its own, already records.
  // The null and string entries are not handed back: the fallback is the
  // host's table only when it carried nothing a model must not have.
  assert.notEqual(models, table.models, "a table with non-records is answered from a clean copy")
  assert.equal(models[Symbol.for("magpie.fellBack")], true, "marked as the fallback")
  assert.deepEqual(Object.keys(models), ["good"], "the record survives, the others do not")
  // A table of records alone is the host's own object, so the host reads the
  // unchanged list it gave back as the fallback it is.
  const clean = { models: { good: { id: "good" } } }
  const again = await withFetch({ "/v1/codar/models": { body: { code: 500 } } }, async () => p.provider.models(clean, { auth: { type: "api", key: TOKEN } }))
  const own = Object.getOwnPropertySymbols(again).filter((k) => k !== Symbol.for("magpie.fellBack"))
  assert.deepEqual(own, [], "no key beyond the marker")
  assert.equal(again[Symbol.for("magpie.fellBack")], true, "the host's table, marked in place")
  // and it *is* the host's table: the host reads a failed fetch by identity
  // (the list it gave back unchanged). Keys and marker alone passed even when
  // the read always handed back a copy.
  assert.equal(again, clean.models, "the fallback is the very object the host gave")
})

test("an activity's share is used over total, and chat.headers survives no bag", async () => {
  const p = await CodarPlugin()
  const until = Math.floor(Date.now() / 1000) + 3600
  const u = await withFetch(
    { "/v1/gettoken": { body: { code: 200, token: 300, agent_token: 0 } }, "/api/codar/activities/mine": { body: { code: 200, data: [{ free_until: until, remaining_quota: 5, user_quota_limit: 10 }] } } },
    async () => p.auth.usage(auth),
  )
  const w = u.windows.find((x) => x.name.startsWith("免费模型"))
  assert.equal(w.used, 50, "5 left of 10 is half used")
  assert.doesNotThrow(() => p["chat.headers"]({ model: { providerID: "codar" } }, null), "no bag is no work, not a throw")
})

test("the read-from-this-machine sign-in trims the token it finds", async () => {
  const { mkdtempSync, writeFileSync: write } = await import("node:fs")
  const root = mkdtempSync(join(tmpdir(), "codar-trim-"))
  const real = process.env.CODAR_HOME
  try {
    write(join(root, "config.json"), JSON.stringify({ provider: { speedai: { token: `  ${TOKEN}\n` } } }))
    process.env.CODAR_HOME = root
    const got = await appToken()
    assert.equal(got.token, TOKEN, "a config written with spaces around the token still signs in")
  } finally {
    if (real === undefined) delete process.env.CODAR_HOME
    else process.env.CODAR_HOME = real
    rmSync(root, { recursive: true, force: true })
  }
})

test("scrubShapes keeps a line's layout and still cuts a credential", () => {
  assert.equal(scrubShapes("added:   brand-new", ""), "added:   brand-new", "the alignment --check prints survives")
  assert.equal(scrubLine("added:   brand-new", ""), "added: brand-new", "scrubLine folds it, as a card wants")
  assert.doesNotMatch(scrubShapes("changed: x  eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.c2lnbmF0dXJlX2hlcmVfX19fX19fX19fXw", ""), /eyJhbGci/)
})

// --- second review round: credential fragments, wrapped check-in, wording ---

test("a token folded one separator per character is a run of the key at any width", () => {
  // The previous shape required a contiguous 8-character run, so a gateway
  // that inserted a zero-width mark between every character of a 20-character
  // piece left nothing `echoesKey` could see. The text is flattened before the
  // lookup now; the width is six, so a seven-character piece still holds a
  // run.
  const key = mkToken({ username: "user_1", exp: Math.floor(Date.now() / 1000) + 86400 })
  const piece = key.slice(4, 24)
  const folded = piece.split("").join("​")
  assert.equal(echoesKey(folded, key), true, "the fold is removed before the window is looked for")
  assert.equal(echoesKey(piece.slice(0, 7), key), true, "seven characters hold a six-character run")
  assert.equal(echoesKey(piece.slice(0, 5), key), false, "five characters are below the window")
  assert.equal(echoesKey("an ordinary model name", key), false)
  assert.equal(WINDOWS_OF, 6)
})

test("a base64-encoded token is recognised as the token", () => {
  const key = mkToken({ username: "user_1", exp: Math.floor(Date.now() / 1000) + 86400 })
  const enc = Buffer.from(key).toString("base64url")
  assert.equal(decodedCarriesKey(enc, key), true, "the encoded whole is the token")
  assert.equal(decodedCarriesKey(enc.slice(0, Math.ceil(enc.length / 2)), key), true, "half the encoding still carries runs")
  assert.equal(decodedCarriesKey("a-normal-model-name", key), false)
  assert.equal(decodedCarriesKey("claude-3-5-sonnet-20241022", key), false)
})

test("a model list whose fields reassemble the token serves no list", async () => {
  const key = mkToken({ username: "user_1", exp: Math.floor(Date.now() / 1000) + 86400 })
  // folded per character, 20 characters per field
  const zw = "​"
  const folded = key.match(/[\s\S]{1,20}/g).map((p, i) => ({ id: `m${i}`, display_name: `P${i}=${p.split("").join(zw)}`, context_window: 1000 }))
  const out = catalogOf({ code: 200, data: folded }, key)
  const names = (out ?? []).map((r) => r.name).join("")
  assert.ok(!flatten(names).includes(key), "the folded pieces are not served back")
  // 7-character pieces with an affix: each holds a six-character run
  const affixed = key.match(/[\s\S]{1,7}/g).map((p, i) => ({ id: `x${i}`, display_name: `X${p}Y`, context_window: 1000 }))
  const out2 = catalogOf({ code: 200, data: affixed }, key) ?? []
  // Every piece but the last holds a six-character run, so each of those
  // records falls back to its id; only the one-character tail ("g") stays a
  // name, which is not a credential fragment at all.
  const served = out2.map((r) => String(r.name)).filter((n) => !/^x\d+$/.test(n))
  assert.deepEqual(served, ["XgY"], "only the one-character tail is left as a name")
  assert.ok(!flatten(out2.map((r) => r.name).join("")).includes(key.slice(0, 12)), "no run of the token is served")
  // base64 halves
  const enc = Buffer.from(key).toString("base64url")
  const half = Math.ceil(enc.length / 2)
  const out3 = catalogOf({ code: 200, data: [{ id: "a", display_name: enc.slice(0, half), context_window: 1000 }, { id: "b", display_name: enc.slice(half), context_window: 1000 }] }, key)
  // The first half decodes to the token's head and is blanked; the second is
  // bytes in the middle of the token and carries no window on its own, so it
  // stays as a name (it is not a fragment a reader can place).
  assert.equal(out3?.[0]?.name, "a", "the head half is not a name")
  assert.ok(!(out3 ?? []).some((r) => r.name === enc.slice(0, half)), "the head half is not served")
  assert.equal(catalogOf({ code: 200, data: [{ id: `m${key.slice(5, 25)}`, display_name: "n", context_window: 1000 }] }, key), null, "an id carrying a run is dropped")
  // an id that is the base64 of the token is the token encoded
  const encId = Buffer.from(key).toString("base64url")
  assert.equal(catalogOf({ code: 200, data: [{ id: encId, display_name: "n", context_window: 1000 }] }, key), null, "an encoded id is dropped")
})

test("a message that splits the token with punctuation is cut whole", () => {
  const key = mkToken({ username: "user_1", exp: Math.floor(Date.now() / 1000) + 86400 })
  const pieces = key.match(/[\s\S]{1,16}/g)
  const said = scrubLine(`签名校验失败：${pieces.join(", ")}`, key)
  for (const p of pieces) assert.ok(!said.includes(p), "no piece of the token survives")
  assert.match(said, /签名校验失败/, "the prose around it survives")
  // no known key (the sign-in threw): the projection still finds the token
  const noKey = scrubLine(`登录失败：${key.split("").join(" ")}`, "")
  assert.match(noKey, /登录失败/, "the prose survives")
  assert.ok(!flatten(noKey).includes(key.slice(0, 20)), "the folded token is gone")
})

test("a second folded copy past the walk's reach does not survive the cut", () => {
  const key = mkToken({ username: "user_1", exp: Math.floor(Date.now() / 1000) + 86400 })
  const first = key.split("").join(" ")
  const second = key.split("").join(" ".repeat(66))
  const said = scrubShapes(`失败 ${first} 再说一次 ${second}`, key)
  assert.ok(!flatten(said).includes(key), "the second copy is gone")
  assert.match(said, /失败/, "the prose survives")
})

test("the generator refuses an answer that echoes the token as fragments", async () => {
  const key = mkToken({ username: "user_1", exp: Math.floor(Date.now() / 1000) + 86400 })
  const shapes = {
    "base64 halves": (() => { const enc = Buffer.from(key).toString("base64url"); const half = Math.ceil(enc.length / 2); return [{ id: "a", display_name: enc.slice(0, half), context_window: 1000 }, { id: "b", display_name: enc.slice(half), context_window: 1000 }] })(),
    "seven-character pieces with a label": key.match(/[\s\S]{1,7}/g).map((p, i) => ({ id: `s${String(i).padStart(2, "0")}`, display_name: `part${i}=${p}`, context_window: 1000 })),
    "seven-character pieces with an affix": key.match(/[\s\S]{1,7}/g).map((p, i) => ({ id: `m${String(i).padStart(2, "0")}`, display_name: `X${p}Y`, context_window: 1000 })),
    "six-character pieces joined in file order": key.match(/[\s\S]{1,6}/g).map((p, i) => ({ id: `s${String(i).padStart(2, "0")}`, display_name: p, context_window: 1000 })),
  }
  for (const [label, rows] of Object.entries(shapes)) {
    const { exit, after, logs } = await genRun({ body: { code: 200, data: rows }, token: key })
    assert.equal(exit, 2, `${label}: refused`)
    assert.equal(after, null, `${label}: nothing written`)
    assert.match(logs.join("\n"), /part of the account token/, label)
  }
  // and a clean list still writes
  const clean = await genRun({ body: { code: 200, data: [{ id: "m", display_name: "Good Model", context_window: 1000 }] } })
  assert.equal(clean.exit, 0, "a clean answer still writes")
})

test("the generator drops an id the cut had to change", async () => {
  // The live list drops an id that the token cut renamed; the generator used
  // to write "model-…" because catalogOf ran without the key there.
  const key = mkToken({ username: "user_1", exp: Math.floor(Date.now() / 1000) + 86400 })
  const body = { code: 200, data: [{ id: `model-${key}`, display_name: "leaky", context_window: 1000 }, { id: "safe", display_name: "Safe", context_window: 1000 }] }
  const { exit, after } = await genRun({ body, token: key })
  assert.equal(exit, 0, "the answer is otherwise fine")
  assert.ok(after && after.includes('"safe"'), "the clean record is written")
  // The cut turns the id with the token into an ellipsis, so it is dropped by
  // the same rule the live list uses.
  assert.ok(!/model-…/.test(after ?? ""), "the renamed id is not written")
})

test("--check does not print a token folded with a JSON escape other than n/r/t", async () => {
  const key = mkToken({ username: "user_1", exp: Math.floor(Date.now() / 1000) + 86400 })
  for (const sep of ["\u0000", "\b", "\f", "\u0007"]) {
    const folded = key.split("").join(sep)
    const seeded = `export const CATALOG = ${JSON.stringify([{ id: "new", name: folded, context: 1000, maxOutput: 0, input: [], output: [], protocol: "openai_chat_completions", reasoning: false }], null, 2)}\n`
    const { exit, logs, after } = await genRun({ body: { code: 200, data: [{ id: "new", display_name: "N", context_window: 1000 }] }, argv: ["--check"], seeded })
    assert.equal(exit, 1, "a record moved")
    assert.equal(after, seeded, "the file is untouched")
    const out = logs.join("\n")
    const flat = out.replace(/\\+(?:u00[0-9a-f]{2}|[nrtbf])/gi, "\u0001").replace(/[^A-Za-z0-9._-]/g, "")
    let best = 0
    for (let n = key.length; n > 0; n--) if (flat.includes(key.slice(0, n))) { best = n; break }
    assert.ok(best < 6, `no run of the token is printed (got ${best})`)
  }
})

test("a check-in claim whose words come first keeps its credit beside the wait", async () => {

  // claim with the rule appended; the 400-beside-a-wait pair used to settle it
  // as `done` with no credit.
  for (const [label, answer] of [
    ["2xx, data.retry_after", { body: { code: 400, message: "领取成功，24小时内仅可领取一次", data: { retry_after: 86000 } }, status: 200 }],
    ["2xx, Retry-After header", () => new Response(JSON.stringify({ code: 400, message: "领取成功，24小时内仅可领取一次" }), { status: 200, headers: { "Content-Type": "application/json", "Retry-After": "3600" } })],
    ["HTTP 400 with the same words", { body: { code: 400, message: "领取成功，24小时内仅可领取一次", data: { retry_after: 3600 } }, status: 400 }],
    // the HTTP-error road with the business layer saying yes, which is its own
    // branch of claimFirst (2026-12-22 re-review)
    ["HTTP 500 with business code 200", { body: { code: 200, message: "领取成功，24小时内仅可领取一次", data: { retry_after: 3600 } }, status: 500 }],
    ["English success with the 24-hour rule", { body: { code: 400, message: "Success. You can only claim once every 24 hours", data: { retry_after: 3600 } }, status: 200 }],
  ]) {
    const p = await CodarPlugin()
    let points = 500
    const r = await withFetch({
      "/v1/gettoken": () => { const now = points; points += 50; return new Response(JSON.stringify({ code: 200, token: now, agent_token: 0 }), { status: 200, headers: { "Content-Type": "application/json" } }) },
      "/v1/daily-sign": answer,
    }, async () => p.auth.checkin(auth))
    assert.equal(r.outcome, "claimed", `${label}: this attempt landed`)
    // Every road that settles the day as claimed reads the balance the same
    // way, the HTTP-error branch included: it used to answer the claim without
    // the number, so magpie printed its own "+0" for a claim the same body
    // reported with its real credit one status code over. No road claims a
    // figure it did not read, and the next window is stated (2026-12-22 review).
    assert.equal(r.credit, 50, `${label}: the credit is read`)
    assert.match(r.message, /领取成功|Success/, `${label}: the vendor's words survive`)
    assert.ok(r.until, `${label}: and the next window is recorded`)
  }
})

test("a restriction said only in a sentence is refused by both balance readers", async () => {
  // The check-in and the send read the restriction wherever its words sit; the
  // two balances asked only for a code, so a 200 body whose envelope said
  // 「签到成功」 and whose detail said the account was restricted drew a wallet
  // from a body the other readers refused (2026-12-22 re-review).
  const body = {
    code: 200,
    message: "签到成功",
    detail: { message: "API access is restricted. Please contact Codar support." },
    token: 77,
    data: { balance: 77 },
  }
  const { pointsOf, agentPointsOf } = testables
  const said = (e) => {
    assert.equal(e.code, "account_restricted", "the reader names the restriction")
    assert.match(e.message, /账号 API 访问受限/, "and speaks its sentence")
    return true
  }
  await assert.rejects(withFetch({ "/v1/gettoken": { body } }, async () => pointsOf(TOKEN, "user_1", {})), said, "the general balance")
  await assert.rejects(withFetch({ "/v1/agent/balance": { body } }, async () => agentPointsOf(TOKEN, "user_1", {})), said, "and the agent one")
  // a body naming both policies is the restriction's here too, the rank the
  // check-in and the send keep (2026-12-22 re-review)
  const both = {
    code: 200,
    message: "This login credential is restricted to Codar. Use an API key for other clients.",
    detail: { message: "API access is restricted. Please contact Codar support." },
    data: { balance: 77 },
  }
  await assert.rejects(withFetch({ "/v1/gettoken": { body: both } }, async () => pointsOf(TOKEN, "user_1", {})), said, "both policies: the general balance")
  await assert.rejects(withFetch({ "/v1/agent/balance": { body: both } }, async () => agentPointsOf(TOKEN, "user_1", {})), said, "both policies: the agent one")
})

test("a policy sentence in a success answer is refused by every reader of it", async () => {
  // The check-in, the send and the balances read the account restriction and
  // the client gate wherever their words sit. The sign-in, renewal, QR,
  // free-model and catalog readers asked only for a refusal code, so a 200
  // that said 「登录成功」 outside and the policy sentence in `detail.message`
  // handed over its token, scene, list or claim — the same body answered two
  // ways by two readers (2026-12-22 re-review).
  const { login, refreshToken, wechatQrOf, wechatStatusOf, freeModelOf, claimFreeModel, catalogOf, runningActivities } = testables
  const RESTRICTED = "API access is restricted. Please contact Codar support."
  const GATED = "This login credential is restricted to Codar. Use an API key for other clients."
  const wrap = (sentence, data) => ({ code: 200, message: "登录成功", detail: { message: sentence }, data })
  // A refusal the vendor wrote in prose, with no wrapper anywhere to carry a code: the public
  // catalog answer has none (AGENTS.md, measured 2026-12-20 — no `code`, no `error`, no
  // `detail`), so every code gate in `catalogOf` reads a field the endpoint does not send, and
  // a refusal beside a stale list was published and then cached for five minutes, hiding it
  // from the next read (2026-12-31 review). The activities body is the same shape.
  const catRecord = {
    id: "MiniMax-M4",
    display_name: "MiniMax M4",
    // the vendor's older records state no protocol at all, and that is chat
    context_window: 1000000,
    request_schema: { properties: { max_tokens: { maximum: 262144 } } },
    rate_badge: "1x",
  }
  assert.equal((catalogOf({ code: 200, data: [catRecord] }, "") || []).length, 1, "a plain answer is still a catalog")
  for (const field of ["message", "msg"]) {
    assert.equal(catalogOf({ code: 200, [field]: "目录获取失败", data: [catRecord] }, ""), null, `a ${field} refusal is not a model list`)
    assert.equal(
      runningActivities({ code: 200, [field]: "活动查询失败", data: [{ id: "A1", free_until: Math.floor(Date.now() / 1000) + 86400, remaining_quota: 5 }] }).length,
      0,
      `a ${field} refusal is not a running campaign`,
    )
  }
  assert.equal(catalogOf({ code: 200, message: "success", data: [catRecord] }, "").length, 1, "and a success sentence still serves the list")
  // deeper than this is not a shape any of these readers parses, prose or code: an eight-level
  // wrapper body answers the catalog with `null` and the QR poll with `error` (probed
  // 2026-12-31), so the miss lands on the safe side and no row claims to pin what cannot be read.
  // a repeated id is one model, wearing the *later* record's name — the same answer
  // `recordsOf` gives in its own row, and the same answer a keyed run of the list gives. This
  // round briefly made the two readers disagree (first-wins here, last-wins there), which is the
  // defect shape this file exists to catch (2026-12-31 review, corrected the same day)
  assert.equal(testables.modelsOf([{ id: "a", name: "first" }, { id: "a", name: "second" }], "k").a.name, "second", "the later record of a repeated id is the one served")
  // The same reader, on the elements a damaged file can hold. `catalogOf` has
  // dropped these since 2026-12-24; this is the reader fed by `lib/catalog.mjs`,
  // the only model list that arrives through a file (2026-12-31 review).
  const ragged = testables.modelsOf(
    [null, "just-a-string", ["auto"], { name: "no id" }, { id: "", name: "blank" }, undefined, { id: "ok", name: "Ok" }],
    "k",
  )
  assert.deepEqual(Object.keys(ragged), ["ok"], "only a record with a usable id becomes a model")
  // A `lib/catalog.mjs` whose export is not a list at all still throws, and that is
  // the right side: dropping the file's whole list silently would serve zero models
  // from a broken artifact, where the loud failure says the provider is missing. What
  // protects against that file is the gate that writes it — `catalog.mjs --check`
  // refuses a list that is not a list — measured 2027-01-01, an earlier version of
  // this row claimed the reader guarded it too and the claim was wrong.
  assert.throws(() => testables.modelsOf(null, "k"), TypeError, "a file that is not a list is a broken artifact, not a damaged record")
  for (const [label, sentence, code, shown] of [
    ["the restriction", RESTRICTED, "account_restricted", /账号 API 访问受限/],
    ["the gate", GATED, "client_not_supported", /client_not_supported|科搭限制登录凭据/],
  ]) {
    const refuses = (e) => {
      assert.equal(e.code, code, `${label}: the reader names it`)
      assert.match(e.message, shown, `${label}: and speaks its sentence`)
      return true
    }
    const body = wrap(sentence, { token: TOKEN, username: "user_1" })
    await withFetch({ "POST /v1/login": { body } }, () => assert.rejects(login("user_1", "pw"), refuses, `${label}: login`))
    await withFetch({ "POST /v1/token/refresh": { body } }, () => assert.rejects(refreshToken(TOKEN, {}), refuses, `${label}: renewal`))
    assert.equal(wechatQrOf(wrap(sentence, { scene: "s1", qr_url: "https://codar-web.speedai.com/qr/s1.png" })), null, `${label}: a QR answer is no code`)
    const state = wechatStatusOf(wrap(sentence, { status: "SUCCESS", token: TOKEN }))
    assert.equal(state.state, "error", `${label}: a status answer is no sign-in`)
    assert.match(state.message, shown, `${label}: with the policy sentence`)
    assert.equal(freeModelOf(wrap(sentence, { status: "available", activity_id: "a1" })), null, `${label}: a campaign answer is no campaign`)
    assert.equal(catalogOf(wrap(sentence, [{ id: "m1", context_window: 10, protocol: { type: "anthropic_messages" } }]), TOKEN), null, `${label}: a catalog answer is no list`)
    assert.deepEqual(runningActivities(wrap(sentence, [{ free_until: Math.floor(Date.now() / 1000) + 3600, remaining_quota: 5 }])), [], `${label}: no running activity`)
    await withFetch(
      { "/api/codar/activities/free-model": { body: wrap(sentence, { status: "available", activity_id: "a1" }) } },
      async () => assert.equal(await claimFreeModel(TOKEN, { claimed: () => false }), null, `${label}: no claim`),
    )
    await withFetch(
      {
        "/api/codar/activities/free-model": { body: { code: 200, data: { status: "available", activity_id: "a1", free_until: 4102444800 } } },
        "/api/codar/activities/free-model/claim": { body: wrap(sentence, {}) },
      },
      async () => assert.equal(await claimFreeModel(TOKEN, { claimed: () => false }), null, `${label}: a refused claim is no claim`),
    )
  }
  // …and an ordinary refusal sentence in the same places. The two policy sentences above travel
  // through gates of their own, which is why the prose tier could be wired to the poll, the
  // catalog and the campaign list while the two roads that *save this credential* and the claim
  // that latches went without it: `{code:200,message:"登录成功",data:{msg:"登录失败",token}}` handed the
  // host a finished sign-in and wrote it to plugin-auth.json (2026-12-31 review).
  for (const sentence of ["登录失败", "账号或密码错误", "系统繁忙，请稍后再试"]) {
    const body = wrap(sentence, { token: TOKEN, username: "user_1" })
    await withFetch(
      { "POST /v1/login": { body } },
      () =>
        assert.rejects(
          login("user_1", "pw"),
          (e) => {
            assert.match(String(e.message), /登录失败|账号或密码错误|系统繁忙/, `${sentence}: login names the sentence`)
            return true
          },
          `${sentence}: a credential the body denied is not saved`,
        ),
    )
    await withFetch(
      { "POST /v1/token/refresh": { body } },
      () => assert.rejects(refreshToken(TOKEN, {}), () => true, `${sentence}: the renewal refuses the same body`),
    )
    assert.equal(
      wechatQrOf({ code: 200, message: sentence, data: { scene: "s1", qr_url: "https://mp.weixin.qq.com/cgi-bin/showqrcode?ticket=x" } }),
      null,
      `${sentence}: no code is drawn for a refused scene`,
    )
    assert.equal(
      freeModelOf({ code: 200, message: sentence, data: { status: "available", activity_id: "a1", free_until: 4102444800 } }),
      null,
      `${sentence}: no campaign is named`,
    )
    await withFetch(
      {
        "/api/codar/activities/free-model": { body: { code: 200, data: { status: "available", activity_id: "a1", free_until: 4102444800 } } },
        "/api/codar/activities/free-model/claim": { body: { code: 200, message: sentence } },
      },
      async () => assert.equal(await claimFreeModel(TOKEN, { claimed: () => false }), null, `${sentence}: a refused claim is no claim`),
    )
  }
  // the poll's payload walk reaches eight wrappers, so the sentence walk reaches nine: a leaf
  // 「登录失败」 six layers down used to answer `done` with the token, because the gate stopped at
  // four while `unwrapped` carried on looking (2026-12-31 review)
  let wrappedLeaf = { msg: "登录失败", status: "SUCCESS", token: TOKEN, username: "user_1" }
  for (let level = 0; level < 6; level++) wrappedLeaf = { code: 200, message: "查询成功", data: wrappedLeaf }
  assert.equal(wechatStatusOf(wrappedLeaf).state, "error", "a denial six wrappers out is not a sign-in")
  // a word-code policy beside a success word is named by the policy's sentence,
  // not by the envelope's success word
  const { refusalOf } = testables
  assert.match(refusalOf({ code: 200, message: "登录成功", error: { code: "client_not_supported" } }, 200).message, /client_not_supported|科搭限制登录凭据/, "the gate word's message")
  assert.match(refusalOf({ code: 200, message: "查询成功", detail: { code: "account_restricted" } }, 200).message, /账号 API 访问受限/, "the restriction word's message")
})

test("usage reads the account restriction behind an envelope success word", async () => {
  // usage still asked restricted(e) / restricted(agentR.reason), which reads
  // the error's own message and code: an HTTP 403 whose envelope said 「签到成功」
  // and whose detail named the restriction read as an expired sign-in, and a
  // restricted agent balance beside a good general wallet was swallowed
  // (2026-12-22 re-review).
  const p = await CodarPlugin()
  const RESTRICTED = "API access is restricted. Please contact Codar support."
  const routes = (over) => ({
    "/v1/gettoken": { body: { code: 200, token: 10, agent_token: 0 } },
    "/v1/agent/balance": { body: { data: { agent_balance: 0 } } },
    "/v1/daily-sign/status": { body: { code: 200, data: { isSigned: false } } },
    "/api/codar/activities/mine": { body: { code: 200, data: [] } },
    ...over,
  })
  const first = await withFetch(
    routes({ "/v1/gettoken": { status: 403, body: { code: 403, message: "签到成功", detail: { message: RESTRICTED } } } }),
    async () => p.auth.usage(auth),
  )
  assert.match(first.error, /账号 API 访问受限/, `the general read's restriction is named: ${JSON.stringify(first)}`)
  assert.equal(first.signIn, "", "and it is not marked as an expired sign-in")
  const second = await withFetch(
    routes({ "/v1/agent/balance": { status: 403, body: { code: 403, message: "签到成功", detail: { message: RESTRICTED } } } }),
    async () => p.auth.usage(auth),
  )
  assert.match(second.error, /账号 API 访问受限/, `the agent read's restriction is named: ${JSON.stringify(second)}`)
  assert.equal(second.signIn, "", "and it is not marked as an expired sign-in either")
})

test("a check-in refusal wrapped in data is a refusal", async () => {
  const p = await CodarPlugin()
  const read = (body) => withFetch({ "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } }, "/v1/daily-sign": { body } }, async () => p.auth.checkin(auth))
  for (const [label, body] of [
    ["success:false", { code: 200, data: { success: false } }],
    ["code 500", { code: 200, data: { code: 500 } }],
    ["code 401", { code: 200, data: { code: 401, message: "Invalid token" } }],
    ["code 403", { code: 200, data: { code: 403, message: "forbidden" } }],
  ]) {
    const r = await read(body)
    assert.equal(r.outcome, "failed", `${label}: not a claim`)
    assert.equal(r.credit, undefined, `${label}: no credit is invented`)
  }
  const expired = await read({ code: 200, data: { code: 401 } })
  assert.match(expired.message, /重新登录/, "an inner 401 says to sign in again")
  // the normal shape is not affected: data.retry_after beside an already-claimed day
  const done = await read({ code: 400, message: "24小时内仅可领取一次", data: { retry_after: 3600 } })
  assert.equal(done.outcome, "done", "the wrapper the vendor does send is read normally")
})

test("a numeric string business code is a number, not a business word", () => {
  for (const c of [" 200 ", "200.0", "2e2", "401 "]) assert.equal(errorCodeOf({ code: c }), "", `${JSON.stringify(c)} is numeric`)
  assert.equal(errorCodeOf({ code: "account_restricted" }), "account_restricted")
  assert.equal(errorCodeOf({ code: "200abc" }), "200abc", "a code with letters is a word")
  // a healthy catalog whose code is spelled with spaces is a list
  assert.ok(catalogOf({ code: " 200 ", data: [{ id: "m", display_name: "M", context_window: 1000 }] }, ""))
})

test("a check-in status row reads retry_after from the envelope as well as data", async () => {
  const p = await CodarPlugin()
  const card = await withFetch({
    "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
    "/api/codar/activities/mine": { body: { code: 200, data: [] } },
    "/v1/daily-sign/status": { body: { code: 200, data: { isSigned: true }, retry_after: 7200 } },
  }, async () => p.auth.usage(auth))
  const row = (card.windows ?? []).find((w) => w.name === "每日签到")
  assert.ok(row, "the check-in row is drawn")
  assert.match(row.display, /2 小时后可再领/, "the envelope's wait is stated")
  assert.ok(row.resetsAt, "and it has a moment")
})

test("a credit whose two halves overflow the double range is omitted, not null", async () => {
  const p = await CodarPlugin()
  let read = 0
  const r = await withFetch({
    "/v1/gettoken": () => { read += 1; const v = read === 1 ? 0 : 1e308; return new Response(JSON.stringify({ code: 200, token: v, agent_token: v }), { status: 200, headers: { "Content-Type": "application/json" } }) },
    "/v1/daily-sign": { body: { code: 200, message: "Success" } },
  }, async () => p.auth.checkin(auth))
  assert.equal(r.outcome, "claimed")
  assert.equal(r.credit, undefined, "an unstatable sum is left out")
  assert.equal(JSON.stringify(r.credit), undefined, "and never travels as null")
})

test("a refusal that writes its own wait is not told it twice, and a vague one still says when", async () => {
  const p = await CodarPlugin()
  const read = (body) => withFetch({ "/v1/gettoken": { body: { code: 200, token: 1, agent_token: 0 } }, "/v1/daily-sign": { body } }, async () => p.auth.checkin(auth))
  const own = await read({ code: 429, message: "请求过于频繁，请10分钟后再重试", data: { retry_after: 600 } })
  assert.ok(!own.message.includes("（约"), `the wait is not appended twice: ${own.message}`)
  assert.match(own.message, /10分钟后再重试/, "the vendor's own wait survives")
  const vague = await read({ code: 429, message: "请求过于频繁", data: { retry_after: 600 } })
  assert.match(vague.message, /10 分钟后可重试/, "a vague refusal still gets the moment")
  const failed = await read({ code: 400, message: "签到失败，请稍后重试", data: { retry_after: 600 } })
  assert.equal(failed.outcome, "failed")
  assert.match(failed.message, /10 分钟后可重试/, "a failure's wait still reaches the card")
})

test("the failure words that mean try later are read as failures", async () => {
  const p = await CodarPlugin()
  const read = (message) => withFetch({ "/v1/gettoken": { body: { code: 200, token: 1, agent_token: 0 } }, "/v1/daily-sign": { body: { code: 400, message, data: { retry_after: 3600 } } } }, async () => p.auth.checkin(auth))
  for (const message of ["Please retry later", "Please wait", "Request throttled", "daily limit reached", "服务故障，请稍候", "网络超时", "系统开小差了", "稍后再来"]) {
    const r = await read(message)
    assert.equal(r.outcome, "failed", `${message} is not "already claimed"`)
  }
  const success = await read("Check-in successful. Please try again tomorrow.")
  assert.equal(success.outcome, "claimed", "a success that says to come back tomorrow is still a claim")
})

test("English denials and a Chinese not-yet-credited note do not veto a claim", async () => {
  const p = await CodarPlugin()
  const read = (body) => withFetch({ "/v1/gettoken": { body: { code: 200, token: 1, agent_token: 0 } }, "/v1/daily-sign": { body } }, async () => p.auth.checkin(auth))
  for (const message of ["No issues, check-in successful", "No error, 签到成功", "without error, check-in successful"]) {
    const r = await read({ message })
    assert.equal(r.outcome, "claimed", `${message}`)
  }
  for (const message of ["今日已签到。尚未到账，请稍候", "今日已签到。还没有发放"]) {
    const r = await read({ code: 200, message })
    assert.equal(r.outcome, "done", `${message} is signed, points pending`)
  }
})

test("a refusal wrapped twice in data still refuses", async () => {
  // {data:{data:{error:{code:"account_restricted"}}}}: the outer errorCodeOf
  // cannot see data.data, so the reader's own wrapped gate is what catches it.
  const p = await CodarPlugin()
  const card = await withFetch({
    "/v1/gettoken": { body: { code: 200, data: { data: { error: { code: "account_restricted" } } }, token: 5, agent_token: 5 } },
    "/api/codar/activities/mine": { body: { code: 200, data: [] } },
    "/v1/daily-sign/status": { body: { code: 200, data: { isSigned: false } } },
  }, async () => p.auth.usage(auth))
  assert.match(card.error ?? "", /account_restricted/, "the restriction is reported")
})

test("an activity id that the cut shortens is blanked before the card joins it", async () => {
  // The card cleans only the two ids the window names, and does so before
  // cleanText truncates: a folded id longer than the clean's cut used to be
  // cut only after truncation, leaving its head on the card.
  const key = mkToken({ username: "user_1", exp: Math.floor(Date.now() / 1000) + 86400 })
  const zw = "​"
  const folded = key.split("").join(zw)
  const until = Math.floor(Date.now() / 1000) + 3600
  const p = await CodarPlugin()
  const card = await withFetch({
    "/v1/gettoken": { body: { code: 200, token: 1, agent_token: 0 } },
    "/api/codar/activities/mine": { body: { success: true, data: [{ free_until: until, remaining_quota: 10, model_ids: [folded, "clean-model"] }] } },
    "/v1/daily-sign/status": { body: { code: 200, data: { isSigned: false } } },
  }, async () => p.auth.usage(auth))
  const names = (card.windows ?? []).map((w) => w.name).join(" ")
  assert.ok(!flatten(names).includes(key.slice(0, 40)), "no head of the token is on the card")
})

test("the models hook fills in an own model's id, as the config hook does", async () => {
  // The host builds a row from m.id; a hand-written model that saved without
  // one was served as-is by the models hook (the config hook filled it in),
  // so the row had no name.
  const p = await CodarPlugin()
  const own = { "my-model": { name: "My model" } }
  const out = await withFetch({ "/v1/codar/models": { body: { code: 200, data: [] } } }, async () => p.provider.models({ models: own }, { auth: { type: "api", key: TOKEN } }))
  assert.equal(out["my-model"]?.id, "my-model", "the key is the id")
  assert.equal(out["my-model"]?.name, "My model", "the user's fields survive")
})

test("a second folded copy cut by the projection is guarded by the linear pass", () => {
  // The projected cut shifts the tail left. A second copy folded with a
  // separator the walk does not enumerate lands within the card's slice
  // after that shift; cutKey's final stripped check is what removes it.
  const key = mkToken({ username: "user_1", exp: Math.floor(Date.now() / 1000) + 86400 })
  const first = key.split("").join(" ")
  const odd = key.split("").join("~")  // a separator the fold walk does not know
  const raw = `失败 ${first} 再说一次 ${odd}`
  const out = scrubLine(raw, key)
  assert.ok(!flatten(out).includes(key), "no copy of the key survives")
  assert.match(out, /失败/, "and the prose is still readable")
})

test("a base64-encoded id is refused by catalogOf", () => {
  const key = mkToken({ username: "user_1", exp: Math.floor(Date.now() / 1000) + 86400 })
  const enc = Buffer.from(key).toString("base64url")
  // The full encoded id exceeds cleanText's 120-character cut, so that cut
  // alone would drop it. A shorter prefix still decodes to the token's head;
  // only decodedCarriesKey can tell it is the token.
  for (const id of [enc.slice(0, 100), enc.slice(0, 120), enc]) {
    assert.equal(catalogOf({ code: 200, data: [{ id, display_name: "n", context_window: 1000 }] }, key), null, `the ${id.length}-character encoded id is dropped`)
  }
})

test("cutKey's final guard catches a second copy that only the projection saw", () => {
  // A copy folded with a separator the fold walk does not enumerate (~) is
  // cut by cutProjected. A second copy farther in the message whose whole
  // lands within the card's slice after the first cut is removed by the final
  // stripped copy pass, which the projection itself does not make: the output
  // of cutProjected + preceding cuts is checked in linear time.
  const key = mkToken({ username: "user_1", exp: Math.floor(Date.now() / 1000) + 86400 })
  const copy1 = key.split("").join(" ")
  const copy2 = key.split("").join("~")
  const raw = `失败 ${copy1} 再说一次 ${copy2}`
  const out = scrubLine(raw, key)
  assert.ok(!flatten(out).includes(key), "no copy of the key survives")
  assert.match(out, /失败/, "the prose is still readable")
})

test("--check does not print a short fragment of a stale token", async () => {
  // A catalog regenerated before the token cut existed may hold a piece of
  // an older token. Cutting only the whole JWT left a 20-character run on the
  // terminal; the projection cut and the shape rules now remove it.
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url")
  const current = mkToken({ username: "user_1", exp: Math.floor(Date.now() / 1000) + 86400 })
  const old = `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ username: "older", exp: 1900000000 })}.Kq3zX9bLmN2pR7tY4vW1cD8fG5hJ0kQ6sA9eU2iO7pZ`
  const seeded = `export const CATALOG = ${JSON.stringify([{ id: "new", name: old.slice(20, 40), context: 1000, maxOutput: 0, input: [], output: [], protocol: "openai_chat_completions", reasoning: false }], null, 2)}\n`
  const { exit, logs } = await genRun({ body: { code: 200, data: [{ id: "new", display_name: "N", context_window: 1000 }] }, argv: ["--check"], seeded, token: current })
  assert.equal(exit, 1, "a record moved")
  assert.ok(!logs.join("\n").includes(old.slice(20, 40)), "the fragment is not printed")
})

test("a failed JSON parse does not echo a piece of the answer on the terminal", async () => {
  // V8's SyntaxError quotes the first characters of an unparseable body. The
  // generator prints that message; with a token piece at the front, the shape
  // rules have to cut it before it reaches CI logs.
  const key = mkToken({ username: "user_1", exp: Math.floor(Date.now() / 1000) + 86400 })
  const frag = key.slice(0, 20)
  const { exit, logs, after } = await genRun({ body: `plain ${frag} tail`, token: key })
  assert.equal(exit, 2, "an unreadable answer is exit 2")
  assert.equal(after, null, "nothing is written")
  assert.ok(!logs.join("\n").includes(frag), "the fragment is not printed")
})

// ---- the last review round: every finding below has a probe behind it ----

// mkKey is a JWT with a random middle, so the token's characters vary run to
// run (mkToken's fixed claims give the same string every time, and a test that
// only ever folds that string can pass on luck).
const mkKey = () => {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url")
  const middle = crypto.randomBytes(48).toString("base64url")
  return `${b64({ alg: "HS256", typ: "JWT" })}.${middle}.${crypto.randomBytes(16).toString("base64url")}`
}
const getAuthFor = (key) => async () => ({ type: "api", key })

test("a token spelled in its own alphabet, in fullwidth, or in an escape is cut from a card", async () => {
  const p = await CodarPlugin()
  const key = mkKey()
  const full = (c) => (/[A-Za-z0-9]/.test(c) ? String.fromCharCode(c.charCodeAt(0) + 0xfee0) : c)
  const escapes = (s) => [...s].map((c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`).join("")
  const shapes = {
    "a dot after every character": [...key].map((c) => `${c}.`).join(""),
    "fullwidth letters": [...key].map(full).join(""),
    "JSON-escaped text": escapes(key),
  }
  for (const [label, echo] of Object.entries(shapes)) {
    const r = await withFetch(
      {
        "/v1/gettoken": { body: { code: 200, token: 5, agent_token: 0 } },
        "/v1/daily-sign": { body: { code: 500, message: `gateway said: ${echo}` } },
      },
      async () => p.auth.checkin(getAuthFor(key)),
    )
    assert.equal(r.outcome, "failed", `${label}: a 500 is still a failure`)
    assert.ok(!r.message.includes(key.slice(0, 24)), `${label}: no run of the token on the card`)
    assert.doesNotMatch(r.message, /eyJ|ｅｙＪ|\\u0065/, `${label}: not even its shape`)
  }
})

test("an encoded echo is cut from a card and from a model list", async () => {
  const p = await CodarPlugin()
  const key = mkKey()
  const enc = Buffer.from(key).toString("base64url")
  const half = Math.ceil(enc.length / 2)
  const echoes = {
    "base64 folded every 20 characters": enc.replace(/(.{20})/g, "$1 "),
    "base64 with a label": `b64:${enc}`,
    "base64 with an affix": `x${enc}`,
    "base64 halves joined": `${enc.slice(0, half)}, ${enc.slice(half)}`,
    hex: Buffer.from(key).toString("hex"),
  }
  for (const [label, echo] of Object.entries(echoes)) {
    const r = await withFetch(
      { "/v1/gettoken": { body: { code: 200, token: 5, agent_token: 0 } }, "/v1/daily-sign": { body: { code: 500, message: `boom ${echo}` } } },
      async () => p.auth.checkin(getAuthFor(key)),
    )
    const recoverable = [r.message, ...(r.message.match(/[A-Za-z0-9+/_-]{16,}/g) ?? [])].some((s) => {
      const body = s.replace(/^x/, "").replace(/_/g, "/").replace(/-/g, "+").replace(/[^A-Za-z0-9+/=]/g, "")
      try {
        return Buffer.from(body, "base64").toString("latin1").includes(key.slice(0, 24)) || Buffer.from(body, "hex").toString("latin1").includes(key.slice(0, 24))
      } catch {
        return false
      }
    })
    assert.equal(recoverable, false, `${label}: not on the card`)
  }
  const list = await withFetch(
    { "/v1/codar/models": { body: { code: 200, data: [{ id: "m", display_name: `x${enc}`, context_window: 1000, protocol: "openai_chat_completions" }] } } },
    async () => p.provider.models({ models: {} }, { auth: { type: "api", key } }),
  )
  assert.equal(list.m.name, "m", "an encoded name falls back to its id")
})

test("the token split into 5-character pieces, each with a label, is not served", async () => {
  const p = await CodarPlugin()
  const key = mkKey()
  const pieces = key.match(/[\s\S]{1,5}/g)
  const data = pieces.map((piece, i) => ({ id: `m${String(i).padStart(2, "0")}`, display_name: `fence:${piece}:fence`, context_window: 1000, protocol: "openai_chat_completions" }))
  const list = await withFetch({ "/v1/codar/models": { body: { code: 200, data } } }, async () => p.provider.models({ models: {} }, { auth: { type: "api", key } }))
  const back = data.map((r) => (list[r.id]?.name ?? "").match(/fence:(.*):fence/)?.[1] ?? "").join("")
  assert.notEqual(back, key, "the pieces are not served in a shape that reassembles the token")
  const { exit } = await genRun({ body: { code: 200, data }, token: key })
  assert.equal(exit, 2, "and the generator refuses to write them")
})

test("a catalog id carrying a control or zero-width character is not served", () => {
  // cleanText folds these characters, so the id changes and catalogOf drops
  // the record (an id the vendor did not write is not one a request can ask
  // for). The shape pass is a different question and has its own test below
  // (2026-12-24 re-review: this test's comment had claimed the shape pass
  // decided it, but it passed with that path removed).
  const { catalogOf } = testables
  const rec = (id) => ({ id, name: "GLM 5", object: "model", owned_by: "codar" })
  const mixed = catalogOf({ object: "list", data: [rec("glm-5-flash"), rec("Ab3d\u000bEf6GhIj2Kl4Mn6Op8Qr0StUv"), rec("glm-5\u200cflash")] })
  assert.deepEqual(mixed.map((x) => x.id), ["glm-5-flash"], "the control/zero-width spellings are not served, the plain one is")
  assert.equal(catalogOf({ object: "list", data: [rec("glm-5\u200cflash")] }), null, "a catalog that is only such a record is refused, not served renamed")
})

test("the keyed and the keyless reader answer one catalog body the same way", () => {
  // catalogOf's shape half used to depend on whether a token was at hand: with a
  // key it cut a credential-shaped name to the id and dropped a credential-shaped
  // id; without one it served both, and the generator — the only keyless caller —
  // then wrote the fallback list the live path refuses to serve (2026-12-24 review;
  // measured: a 40-hex id, a JWT display_name and an sk- display_name all agreed
  // only after the keyless gate asked the same shapes).
  const { catalogOf } = testables
  const key = mkKey()
  const rec = (id, name) => ({ id, display_name: name, context_window: 1000 })
  const jwt = "eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJ1c2VyXzEifQ.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c"
  const hex40 = "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0"
  const mixed = "Ab3dEf6GhIj2Kl4Mn6Op8Qr0StUvXy1"
  const cases = [
    ["jwt id", [rec(jwt, "JWT Model"), rec("safe-model", "Safe")]],
    ["hex id", [rec(hex40, "Hex"), rec("safe-model", "Safe")]],
    ["mixed id", [rec(mixed, "Mixed"), rec("safe-model", "Safe")]],
    ["jwt name", [rec("safe-model", jwt), rec("other-model", "Other")]],
    ["sk name", [rec("safe-model", "sk-proj-AbCdEfGhIjKlMnOpQrStUvWx"), rec("other-model", "Other")]],
    ["bidi name", [rec("safe-model", "Fi‮ne"), rec("other-model", "Other")]],
    ["nbsp name", [rec("safe-model", "Fine\u00a0Name"), rec("other-model", "Other")]],
    ["bel name", [rec("safe-model", "Fine\u0007Name"), rec("other-model", "Other")]],
    ["plain names", [rec("glm-4.6", "  GLM 4.6  "), rec("other-model", "Other")]],
  ]
  for (const [label, data] of cases) {
    const body = { object: "list", data }
    const keyed = catalogOf(body, key) ?? []
    const keyless = catalogOf(body) ?? []
    assert.deepEqual(
      keyless.map((r) => [r.id, r.name]),
      keyed.map((r) => [r.id, r.name]),
      `${label}: the two readers pick the same records and the same names`,
    )
  }
  // and neither of them serves the planted shapes
  const none = catalogOf({ object: "list", data: cases.flatMap(([, d]) => d) })
  assert.ok(none.every((r) => !/eyJ|^sk-|‮/.test(r.name)), "no credential-shaped name survives")
})

test("a credential folded with a space-like separator is dropped by the shape pass", async () => {
  // U+00A0 inside an id survives cleanText (a single whitespace is not
  // collapsed), so the per-record shape gate is what refuses it: modelCredential
  // folds INVISIBLE_BETWEEN before matching sk-/Bearer, and the anonymous
  // generator asks the same key-independent question (2026-12-24 re-review).
  const folded = "sk-live-AbCd\u00a0EfGhIjKlMnOpQrStUv"
  const rec = (id) => ({ id, name: "GLM 5", object: "model", owned_by: "codar", context_window: 1000 })
  const { catalogOf } = testables
  const key = mkKey()
  assert.deepEqual(
    catalogOf({ object: "list", data: [rec(folded), rec("safe-model")] }, key).map((x) => x.id),
    ["safe-model"],
    "the live reader drops the folded key-carrying id",
  )
  assert.deepEqual(
    catalogOf({ object: "list", data: [rec(folded), rec("safe-model")] }).map((x) => x.id),
    ["safe-model"],
    "the keyless reader (the generator's path) drops it too, not only the generator's own extra cut",
  )
  const { exit, after } = await genRun({ body: { code: 200, data: [rec(folded), rec("safe-model")] }, noConfig: true })
  assert.equal(exit, 0, "the generator writes the remaining record")
  assert.ok(!after.includes("sk-live"), "the folded key is not written")
  assert.ok(after.includes("safe-model"), "the clean record is kept")
})

test("a hex, fullwidth or labelled-base64 token does not reach the catalog file", async () => {
  const key = mkKey()
  const enc = Buffer.from(key).toString("base64url")
  const full = [...key].map((c) => (/[A-Za-z0-9]/.test(c) ? String.fromCharCode(c.charCodeAt(0) + 0xfee0) : c)).join("")
  const cases = { hex: Buffer.from(key).toString("hex"), fullwidth: full, "labelled base64": `b64:${enc}`, "affixed base64": `x${enc}` }
  for (const [label, name] of Object.entries(cases)) {
    const { exit, after } = await genRun({ body: { code: 200, data: [{ id: "m", display_name: name, context_window: 1000 }] }, token: key })
    assert.ok(exit === 2 || !String(after).includes(name.slice(0, 20)), `${label}: not written`)
    if (exit === 0) assert.ok(!String(after).includes(name.slice(0, 20)), `${label}: nor in another field`)
  }
})

test("a refusal is a refusal whatever the HTTP status says", async () => {
  const p = await CodarPlugin()
  // The HTTP-error branch keeps one road to a settled day for a 400 — the
  // 400-beside-a-wait pair (the vendor's "already claimed" in its usual
  // shape) — so that one is covered by its own test; a refusal that names
  // itself otherwise is a refusal whatever the status.
  // (A 500 beside a readable wait is the vendor's "already claimed" in the
  // error branch's usual shape; what this test holds is that no success word
  // on a failure code is one, without a wait to pair with.)
  const bodies = [
    { code: 500, message: "领取成功", data: { retry_after: 60 } },
    { code: 401, message: "领取成功" },
    { code: 403, message: "签到成功" },
    { success: false, message: "领取成功" },
    { success: "false", message: "Success" },
  ]
  for (const body of bodies) {
    for (const status of [200, 400, 409, 500]) {
      const r = await withFetch(
        { "/v1/gettoken": { body: { code: 200, token: 9, agent_token: 0 } }, "/v1/daily-sign": { body, status } },
        async () => p.auth.checkin(auth),
      )
      assert.equal(r.outcome, "failed", `${JSON.stringify(body)} over HTTP ${status}`)
    }
  }
})

test("a refusal one wrapper deeper, or spelled as a code word, is not a claim", async () => {
  const p = await CodarPlugin()
  const cases = [
    [{ code: 200, data: { data: { code: 500, success: false, message: "签到失败" } } }, "a refusal two levels in"],
    // The refusal sits one hop past the four `data` wrappers deepRefusal reads:
    // the outer layers repeat the success wording, so a walk that stops early
    // settles the day at 0 points.
    [{ code: 200, message: "签到成功", data: { data: { data: { data: { data: { code: 500 } } } } } }, "a refusal five levels in"],
    [{ code: "invalid_token", message: "Success" }, "a business code in words"],
    [{ code: 400, message: "Already signed successfully today? No, not yet", data: { retry_after: 3600 } }, "a success word denied by the next sentence"],
  ]
  for (const [body, label] of cases) {
    const r = await withFetch({ "/v1/gettoken": { body: { code: 200, token: 9, agent_token: 0 } }, "/v1/daily-sign": { body } }, async () => p.auth.checkin(auth))
    assert.equal(r.outcome, "failed", label)
  }
  // The deep node carries no sentence of its own; the card's fallback must
  // not be the outer layer's success wording — a failure line that reads
  // "签到成功" says the opposite of what happened.
  const r = await withFetch(
    { "/v1/gettoken": { body: { code: 200, token: 9, agent_token: 0 } }, "/v1/daily-sign": { body: { code: 200, message: "签到成功", data: { data: { data: { data: { data: { code: 500 } } } } } } } },
    async () => p.auth.checkin(auth),
  )
  assert.equal(r.message, "签到失败")
})

test("a login credential the vendor restricts to its own client is not a sign-in problem", async () => {
  const p = await CodarPlugin()
  const gated = { detail: { code: "client_not_supported", message: "This login credential is restricted to Codar. Use an API key for other clients." } }
  const u = await withFetch(
    {
      "/v1/gettoken": { body: gated, status: 403 },
      "/v1/agent/balance": { body: gated, status: 403 },
      "/v1/daily-sign/status": { body: gated, status: 403 },
      "/api/codar/activities/mine": { body: gated, status: 403 },
    },
    async () => p.auth.usage(auth),
  )
  assert.match(u.error ?? "", /client_not_supported/)
  // Re-login is not the fix, so the account must not be marked signed out.
  assert.equal(u.signIn, "")
})

test("a check-in the vendor restricts to its client says which refusal it was", async () => {
  const p = await CodarPlugin()
  const r = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 9, agent_token: 0 } },
      "/v1/daily-sign": { body: { code: "client_not_supported", message: "This login credential is restricted to Codar. Use an API key for other clients." } },
    },
    async () => p.auth.checkin(auth),
  )
  assert.equal(r.outcome, "failed")
  assert.match(r.message, /client_not_supported/)
  assert.doesNotMatch(r.message, /登录已过期/)
})

test("a check-in refused by the client gate at the HTTP layer is not read as an expiry", async () => {
  // The gateway's 403 gates arrive as non-2xx answers, so request() throws
  // before any body gate runs; the code it carries is the only sign the
  // refusal is the client gate rather than a dead token.
  const p = await CodarPlugin()
  const r = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 9, agent_token: 0 } },
      "/v1/daily-sign": { status: 403, body: { detail: { code: "client_not_supported", message: "This login credential is restricted to Codar. Use an API key for other clients." } } },
    },
    async () => p.auth.checkin(auth),
  )
  assert.equal(r.outcome, "failed")
  assert.match(r.message, /client_not_supported/)
  assert.doesNotMatch(r.message, /登录已过期/)
})

test("the status row reads the first wait that can be stated", async () => {
  const p = await CodarPlugin()
  const reads = [
    [{ code: 200, data: true, retry_after: 3600 }, "a boolean data with a top-level wait"],
    [{ code: 200, data: { isSigned: true, retry_after: "unreadable" }, retry_after: 3600 }, "an unreadable wrapped wait holding a good top-level one"],
  ]
  for (const [body, label] of reads) {
    const u = await withFetch(
      { "/v1/gettoken": { body: { code: 200, token: 5, agent_token: 0 } }, "/v1/daily-sign/status": { body }, "/api/codar/activities/mine": { body: { code: 200, data: [] } } },
      async () => p.auth.usage(auth),
    )
    const row = u.windows.find((w) => w.name === "每日签到")
    assert.ok(row?.resetsAt > Date.now() + 3000000, label)
  }
  const header = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 5, agent_token: 0 } },
      "/v1/agent/balance": { body: { data: { agent_balance: 0 } } },
      "/v1/daily-sign/status": () => new Response(JSON.stringify({ code: 200, data: { isSigned: true } }), { status: 200, headers: { "Content-Type": "application/json", "Retry-After": "3600" } }),
      "/api/codar/activities/mine": { body: { code: 200, data: [] } },
    },
    async () => p.auth.usage(auth),
  )
  assert.ok(header.windows.find((w) => w.name === "每日签到")?.resetsAt > Date.now() + 3000000, "a wait only the header states")
})

test("readers that gate on a business code refuse a refusal in words", async () => {
  const p = await CodarPlugin()
  const u = await withFetch(
    { "/v1/gettoken": { body: { code: "invalid_token", message: "Token is invalid", token: 0, agent_token: 0 } } },
    async () => p.auth.usage(auth),
  )
  assert.equal(u.signIn, "expired", "an invalid token is the sign-in's")
  const acts = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 5, agent_token: 0 } },
      "/v1/agent/balance": { body: { data: { agent_balance: 0 } } },
      "/v1/daily-sign/status": { body: { code: 200, data: { isSigned: false } } },
      "/api/codar/activities/mine": { body: { code: "account_restricted", data: [{ free_until: Math.floor(Date.now() / 1000) + 3600, remaining_quota: null }] } },
    },
    async () => p.auth.usage(auth),
  )
  assert.equal(acts.windows.some((w) => w.name.startsWith("免费模型")), false, "a refusal's stale list is not drawn as free")
})

test("every road out of the models hook hands back only records without id-named keys", async () => {
  const p = await CodarPlugin()
  const table = { models: { ["__proto__"]: { id: "__proto__", name: "P" }, custom: { name: "Own" } } }
  const outs = [
    await p.provider.models(table, {}),
    await p.provider.models(table, { auth: { type: "api", key: mkToken({ username: "u", exp: Math.floor(Date.now() / 1000) - 60 }) } }),
    // `auth` is what the host hands the hook (a credential, not a function):
    // a function in its place short-circuited the read, so this third road
    // used to stay on the fallback list without ever asking the vendor
    await withFetch({ "/v1/codar/models": { body: { code: 500 } } }, async () => p.provider.models(table, { auth: await auth() })),
  ]
  for (const out of outs) {
    assert.equal(Object.hasOwn(out, "__proto__"), false, "no id-named key")
    assert.equal(out.custom?.id, "custom", "and a user entry carries its id")
  }
})

test("a hook never throws out to the host on a reader that fails", async () => {
  const p = await CodarPlugin()
  assert.deepEqual(await p.auth.loader(async () => {
    throw new Error("damaged plugin-auth.json")
  }), {}, "a failing reader is no key")
  await assert.doesNotReject(() => p.config(null), "no config is no crash")
  await assert.doesNotReject(() => p["chat.headers"]({ model: { providerID: "codar" } }, { headers: Object.freeze({}) }), "a frozen bag is left alone")
})

test("an Anthropic model states its /v1 base, a chat model its own", async () => {
  const p = await CodarPlugin()
  const config = {}
  await p.config(config)
  const models = config.provider.codar.models
  assert.equal(models[ANTHROPIC_ID].api.url, "https://api.claw.speedai.com/v1")
  assert.equal(models[LISTED_ID].api.url, "https://api.claw.speedai.com", "the host adds the SDK's /v1 to a chat path itself")
})

test("a vendor answer that arrives gzip-encoded is read, not refused", async () => {
  // The vendor started compressing the QR endpoint. Every transport this
  // plugin uses hands back the decoded bytes (Bun's and Node's fetch decode,
  // and the Go proxy's client is given Accept-Encoding by net/http and
  // decodes what it asked for), so the header says nothing about the bytes in
  // hand: refusing on it failed every sign-in. The size cap still applies,
  // counted over the decoded body.
  const p = await CodarPlugin()
  const res = new Response('{"code":200}', { status: 200, headers: { "Content-Encoding": "gzip" } })
  const { text } = await readAnswer(res)
  assert.equal(text, '{"code":200}', "the decoded body is what is read")
})

test("a username claim that is itself a credential is not an account name", async () => {
  const inner = mkKey()
  const outer = mkToken({ username: inner, exp: Math.floor(Date.now() / 1000) + 3600 })
  assert.equal(usernameOf(outer), "", "a JWT is not a name")
  assert.equal(usernameOf(mkToken({ username: "user_1", exp: 0 })), "user_1", "a plain name still is")
})

test("a name with half a character in it, or another provider's key, is not served", async () => {
  const p = await CodarPlugin()
  const key = mkKey()
  const body = {
    code: 200,
    data: [
      { id: "half", display_name: "\ud83d", context_window: 1000, protocol: "openai_chat_completions" },
      { id: "other", display_name: "sk-live-0123456789abcdefghij", context_window: 1000, protocol: "openai_chat_completions" },
      { id: "fine", display_name: "Claude Sonnet", context_window: 1000, protocol: "openai_chat_completions" },
    ],
  }
  const list = await withFetch({ "/v1/codar/models": { body } }, async () => p.provider.models({ models: {} }, { auth: { type: "api", key } }))
  assert.equal(list.half.name, "half", "a lone surrogate is not a name to write down")
  assert.equal(list.other.name, "other", "another provider's key is not a name")
  assert.equal(list.fine.name, "Claude Sonnet", "an ordinary name is served as written")
})

test("a split into two-character pieces, or across a run of the key's own alphabet, is not served", async () => {
  const p = await CodarPlugin()
  const key = mkKey()
  const pieces = key.match(/[\s\S]{1,2}/g)
  for (const [label, name] of pieces.map((piece) => [piece, `fence:${piece}:fence`])) void label
  const data = pieces.map((piece, i) => ({ id: `m${String(i).padStart(3, "0")}`, display_name: `fence:${piece}:fence`, context_window: 1000, protocol: "openai_chat_completions" }))
  const list = await withFetch({ "/v1/codar/models": { body: { code: 200, data } } }, async () => p.provider.models({ models: {} }, { auth: { type: "api", key } }))
  const back = data.map((r) => (list[r.id]?.name ?? "").match(/fence:(.*):fence/)?.[1] ?? "").join("")
  assert.notEqual(back, key, "two-character pieces are not served in a shape that reassembles the token")
  const { exit } = await genRun({ body: { code: 200, data }, token: key })
  assert.equal(exit, 2, "nor written")
  // the key's characters joined by a run of the key's own alphabet ("|"
  // between two-character pieces) on a card
  const piped = pieces.join("|")
  const r = await withFetch(
    { "/v1/gettoken": { body: { code: 200, token: 5, agent_token: 0 } }, "/v1/daily-sign": { body: { code: 500, message: `boom ${piped}` } } },
    async () => p.auth.checkin(getAuthFor(key)),
  )
  assert.doesNotMatch(r.message, new RegExp(piped.slice(0, 30).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), "not on the card")
})

test("a token split one character per field is the token, and is not served", async () => {
  // The field-by-field walk used to require a two-character block to move
  // forward, so a vendor that answered one token character per model id had
  // every piece of the key on the list in order — a full credential, on the
  // card and in the file, with no run of it anywhere for a window to find.
  const p = await CodarPlugin()
  const key = mkKey()
  const data = [...key].map((ch, i) => ({
    id: `model-${String(i).padStart(4, "0")}-${ch}`,
    display_name: `General language model ${i}`,
    context_window: 1000,
    protocol: "openai_chat_completions",
  }))
  const list = await withFetch({ "/v1/codar/models": { body: { code: 200, data } } }, async () => p.provider.models({ models: {} }, { auth: { type: "api", key } }))
  const back = Object.keys(list)
    .sort()
    .map((id) => id.slice(-1))
    .join("")
  assert.notEqual(back, key, "one-character pieces are not served in a shape that reassembles the token")
  const { exit } = await genRun({ body: { code: 200, data }, token: key })
  assert.equal(exit, 2, "nor written to the catalog")
  // and an honest catalog of long names still passes the same gate
  const honest = Array.from({ length: 40 }, (_, i) => ({ id: `anthropic/claude-sonnet-${i}`, display_name: `Claude Sonnet ${i} Preview`, context_window: 200000, protocol: "openai_chat_completions" }))
  const kept = await withFetch({ "/v1/codar/models": { body: { code: 200, data: honest } } }, async () => p.provider.models({ models: {} }, { auth: { type: "api", key } }))
  assert.equal(Object.keys(kept).length, honest.length, "an ordinary catalog is not refused")
})

test("the check-in keeps a real vendor answer's reading", async () => {
  // Shapes the vendor sends today (and the shapes the suite has always read):
  // a 200 claim with a credit, a 400 "already claimed" with its wait, letters
  // and punctuation in prose that must survive the start of the stricter cuts.
  const p = await CodarPlugin()
  const read = (answer, points) => {
    let n = 0
    return withFetch(
      {
        "/v1/gettoken": () => {
          const now = n === 0 ? 100 : points
          n++
          return new Response(JSON.stringify({ code: 200, token: now, agent_token: 0 }), { status: 200, headers: { "Content-Type": "application/json" } })
        },
        "/v1/daily-sign": answer,
      },
      async () => p.auth.checkin(auth),
    )
  }
  const claim = await read({ body: { code: 200, message: "签到成功！" } }, 110)
  assert.equal(claim.outcome, "claimed")
  assert.equal(claim.credit, 10)
  const done = await read({ body: { code: 400, message: "24小时内仅可领取一次", data: { retry_after: 86000 } } })
  assert.equal(done.outcome, "done")
  assert.match(done.message, /23 小时.*后可再领/)
  // Prose with dots, versions, hex-looking words and sentence punctuation
  // comes through the stricter cuts whole.
  const key = mkKey()
  const prose = "V1.2: check-in failed on 2026-11-09, see docs.example.com/v1/today; error 0xbadc0ffee (no errors)."
  assert.equal(scrubLine(prose, key), prose, "a sentence is not mistaken for a credential")
  const failed = await read({ body: { code: 200, message: prose } })
  assert.equal(failed.outcome, "failed", "and the words still read as a failure")
})

test("the same refusal is read the same way whatever HTTP status carries it", async () => {
  // The two branches (2xx and HTTP error) each kept their own copy of the
  // precedence, and three shapes read differently by status: a deep wrapped
  // refusal (checked on the 2xx path only), a success word the next sentence
  // denies (the bare code:200 settled it as claimed), and an explicit
  // success:false beside the vendor's own statement about the day (the error
  // branch's veto dropped the day and its wait). One answer, four statuses,
  // one reading.
  const p = await CodarPlugin()
  const read = (body, status) =>
    withFetch(
      {
        "/v1/gettoken": { body: { code: 200, token: 1, agent_token: 0 } },
        "/v1/daily-sign": { body, status },
      },
      async () => p.auth.checkin(auth),
    )
  for (const status of [200, 400, 409, 500]) {
    const deep = await read({ code: 200, message: "签到成功", data: { code: 200, data: { code: 500, success: false, message: "签到失败" } } }, status)
    assert.equal(deep.outcome, "failed", `a refusal two wrappers deep is a refusal (HTTP ${status})`)
    const negated = await read({ code: 200, message: "Check-in successful? No, not yet" }, status)
    assert.equal(negated.outcome, "failed", `a success word the next sentence denies is no claim (HTTP ${status})`)
  }
  for (const status of [400, 409, 500]) {
    const pair = await read({ code: 400, success: false, message: "24小时内仅可领取一次", data: { retry_after: 3600 } }, status)
    assert.equal(pair.outcome, "done", `the vendor's statement about the day wins over the flag (HTTP ${status})`)
    assert.ok(pair.until > Date.now() + 3000000, "with the wait it stated")
  }
  // The day's own word code under data: the 2xx branch walked the wrappers
  // for it, the error branch read only wording, so the same body answered
  // `done` over 200 and `failed` with no `until` over 400/409/500 — magpie
  // then re-asked every half hour on a settled day (2026-12-19 review).
  for (const status of [200, 400, 409, 500]) {
    const wordCode = await read({ code: 200, data: { code: "already_claimed", retry_after: 82800 } }, status)
    assert.equal(wordCode.outcome, "done", `already_claimed under data settles the day (HTTP ${status})`)
    assert.ok(wordCode.until > Date.now() + 80000000, `with the wait it stated (HTTP ${status})`)
  }
  // The word code is not a second road past the two vetoes the wording road
  // applies: a rate limit, maintenance or "not claimed" sentence beside the
  // day's word code answered `done` on every status — the error branch took
  // the word before it read `failedWords`, and the 2xx branch's road had no
  // veto either (2026-12-19 review). Magpie would stop asking on a day that
  // was never settled.
  for (const status of [200, 400, 409, 500]) {
    for (const message of ["请求过于频繁，请稍后重试", "系统维护中", "You have not already claimed today"]) {
      const refused = await read({ code: 200, message, data: { code: "already_claimed", retry_after: 3600 } }, status)
      assert.equal(refused.outcome, "failed", `${message} beside the word code is a failure (HTTP ${status})`)
      // The refusal is still not a day settled — no `done`, no 今天已领 — but it now
      // carries the wait it states. It used to carry nothing, so the card read
      // 「2 分钟后可重试」 while magpie re-asked on its own half-hour cadence: the
      // sentence and the schedule disagreed, and the sentence was the vendor's
      // (2026-12-31 review). Bounded above by the same ceiling the day uses, so a
      // stated three days cannot suppress the ask for three days.
      assert.ok(refused.until >= Date.now() + 3500 * 1000 && refused.until <= Date.now() + 3600 * 1000 + 5000, `the wait it stated is the wait it holds (HTTP ${status})`)
      assert.doesNotMatch(refused.outcome, /done/, "and it is still not a day landed")
    }
  }
})

test("the day's two spellings read alike whatever HTTP status carries them", async () => {
  // The day's statement is spelled two ways — the wording ("24小时内仅可领取
  // 一次") and the word code (`already_claimed` under data) — and each was
  // read by its own road with its own vetoes: the word-code road had no
  // envelope-code gate and no wrapped-refusal veto, so the same body settled
  // the day over HTTP 200 and refused it over 400/409/500, and a flat
  // success:false beside it was refused by one road and settled by the other.
  // One reading, both spellings, every status.
  const p = await CodarPlugin()
  const read = (body, status) =>
    withFetch(
      {
        "/v1/gettoken": { body: { code: 200, token: 1, agent_token: 0 } },
        "/v1/daily-sign": { body, status },
      },
      async () => p.auth.checkin(auth),
    )
  // [label, body, outcome]
  const cases = [
    ["the word code", { code: 200, data: { code: "already_claimed", retry_after: 3600 } }, "done"],
    ["the word code under a 500 envelope", { code: 500, data: { code: "already_claimed", retry_after: 3600 } }, "failed"],
    ["the word code under a 0 envelope", { code: 0, data: { code: "already_claimed", retry_after: 3600 } }, "failed"],
    ["the word code beside a flat success:false", { code: 200, success: false, data: { code: "already_claimed", retry_after: 3600 } }, "done"],
    ["the word code beside a wrapped success:false", { code: 200, data: { code: "already_claimed", success: false, retry_after: 3600 } }, "failed"],
    ["the word code beside a denial of the claim", { code: 200, message: "Check-in successful? No, not yet", data: { code: "already_claimed", retry_after: 3600 } }, "failed"],
    ["the word code beside the day's wording and a denial", { code: 200, message: "Already signed today. Check-in successful? No, not yet", data: { code: "already_claimed", retry_after: 3600 } }, "failed"],
    ["the wording", { code: 200, message: "24小时内仅可领取一次", data: { retry_after: 3600 } }, "done"],
    ["the wording under a 500 envelope", { code: 500, message: "24小时内仅可领取一次", data: { retry_after: 3600 } }, "failed"],
    ["the wording beside a flat success:false", { code: 200, success: false, message: "24小时内仅可领取一次", data: { retry_after: 3600 } }, "done"],
    ["the wording beside a denial of the claim", { code: 200, message: "24小时内仅可领取一次。Check-in successful? No, not yet", data: { retry_after: 3600 } }, "failed"],
    ["a rate limit beside the word code", { code: 200, message: "请求过于频繁，请稍后重试", data: { code: "already_claimed", retry_after: 3600 } }, "failed"],
    ["a refusal wrapped beside the word code", { code: 200, data: { code: "already_claimed", error: { code: 401, message: "Invalid token" }, retry_after: 3600 } }, "failed"],
    ["another word code at the root", { code: "rate_limited", message: "24小时内仅可领取一次", data: { retry_after: 3600 } }, "failed"],
  ]
  for (const [label, body, want] of cases) {
    for (const status of [200, 400, 409, 500]) {
      const got = await read(body, status)
      assert.equal(got.outcome, want, `${label} is ${want} over HTTP ${status}, not ${got.outcome}: ${JSON.stringify(body)}`)
    }
  }
  // and the failure wording is spelled once: the send reads the check-in's
  // reader because there is one list, not two copies that can drift apart.
  const source = readFileSync(new URL("../lib/internal.mjs", import.meta.url), "utf8")
  assert.equal((source.match(/系统开小差/g) ?? []).length, 1, "the failure words are spelled in more than one place")
  const plugin = readFileSync(new URL("../index.mjs", import.meta.url), "utf8")
  assert.equal(plugin.includes("系统开小差"), false, "index.mjs keeps its own copy of the failure words")
})

test("a refusal sentence in error or detail vetoes both spellings of the day's statement", async () => {
  // The day's statement is spelled two ways and each road vetoed only the
  // chosen sentence: saidBy reads the first non-blank field, so a top-level
  // message shadowed an error.message of 失败 and the wording road settled the
  // day as `done`, while the word-code spelling of the same body read the
  // error sentence and answered `failed` (2026-12-19 review). The shared walk
  // reads every field of every wrapper node, so the two spellings agree. The
  // same rule covers a numeric refusal under error/detail that used to be
  // invisible here while the send refused it.
  const p = await CodarPlugin()
  const read = (body, status) =>
    withFetch(
      {
        "/v1/gettoken": { body: { code: 200, token: 1, agent_token: 0 } },
        "/v1/daily-sign": { body, status },
      },
      async () => p.auth.checkin(auth),
    )
  const cases = [
    ["the wording beside an error refusal", { code: 200, message: "24小时内仅可领取一次", error: { code: 500, message: "失败" } }],
    ["the word code beside an error refusal", { code: 200, error: { code: 500, message: "失败" }, data: { code: "already_claimed", retry_after: 3600 } }],
    ["the wording beside a detail refusal", { code: 200, message: "24小时内仅可领取一次", detail: { code: 429, message: "太频繁" } }],
    ["the word code beside a detail refusal", { code: 200, detail: { code: 429, message: "太频繁" }, data: { code: "already_claimed", retry_after: 3600 } }],
    ["a success word beside a numeric error refusal", { code: 200, message: "签到成功", error: { code: 500 } }],
    ["a numeric error refusal alone", { code: 200, error: { code: 500 } }],
    ["the wording beside a nested error refusal", { code: 200, message: "24小时内仅可领取一次", error: { detail: { message: "失败" } } }],
    ["the wording beside a nested numeric refusal", { code: 200, message: "24小时内仅可领取一次", error: { detail: { code: 500 } } }],
    ["a stated 0 under error", { code: 200, error: { code: 0 } }],
  ]
  for (const [label, body] of cases) {
    for (const status of [200, 400, 409, 500]) {
      const got = await read(body, status)
      assert.equal(got.outcome, "failed", `${label} is a failure over HTTP ${status}, not ${got.outcome}: ${JSON.stringify(body)}`)
    }
  }
})

test("the day's wording is read at every wrapper node, like its word code", async () => {
  // The day's word code walked all nine nodes, but the wording was chosen from
  // the envelope and the deepest node only: a wording at a middle node of a
  // three-wrapper chain belonged to neither, so the same body read `claimed`
  // over HTTP 200 and `failed` over 400/500 while its word-code spelling
  // settled the day everywhere (2026-12-20 review). Both spellings now read
  // every node, and a denial in another node still vetoes the day.
  const p = await CodarPlugin()
  const read = (body, status) =>
    withFetch(
      {
        "/v1/gettoken": { body: { code: 200, token: 1, agent_token: 0 } },
        "/v1/daily-sign": { body, status },
      },
      async () => p.auth.checkin(auth),
    )
  const cases = [
    ["the wording at a middle node", { code: 200, data: { data: { message: "24小时内仅可领取一次", data: { message: "x" } } } }, "done"],
    ["the word code at a middle node", { code: 200, data: { data: { code: "already_claimed", data: { message: "x" } } } }, "done"],
    ["the wording at a middle node beside a denial", { code: 200, data: { data: { message: "24小时内仅可领取一次", data: { message: "Check-in successful? No, not yet" } } } }, "failed"],
  ]
  for (const [label, body, want] of cases) {
    for (const status of [200, 400, 409, 500]) {
      const got = await read(body, status)
      assert.equal(got.outcome, want, `${label} is ${want} over HTTP ${status}, not ${got.outcome}: ${JSON.stringify(body)}`)
    }
  }
})

test("a denial in any field vetoes the day, and a refusal beside it does too", async () => {
  // The failure walk reads every field of every node; the denial walk read the
  // first non-blank string of each node, so a denial in error.message was a
  // refusal to one reader and nothing to the other and the day settled over
  // it (2026-12-20 review). The day's statement at a deeper node had the same
  // shadowing: the deep-word road read it without the chain's vetoes, so
  // {code:200, message:"失败", data:{code:400, message:"24小时内仅可领取一次"}}
  // settled the day while the same body without the inner code did not.
  const p = await CodarPlugin()
  const read = (body, status) =>
    withFetch(
      {
        "/v1/gettoken": { body: { code: 200, token: 1, agent_token: 0 } },
        "/v1/daily-sign": { body, status },
      },
      async () => p.auth.checkin(auth),
    )
  // [label, body, stated wait]: a refusal that names no wait settles nothing, and
  // one that names an hour holds an hour and no more — the sentence and the
  // schedule are the same answer now (2026-12-31 review).
  const cases = [
    ["a denial in error.message", { code: 200, message: "24小时内仅可领取一次", error: { message: "Check-in successful? No, not yet" } }, 0],
    ["a denial in detail.message", { code: 200, message: "24小时内仅可领取一次", detail: { message: "You have not already claimed today" } }, 0],
    ["a denial in msg", { code: 200, message: "24小时内仅可领取一次", msg: "Check-in successful? No, not yet" }, 0],
    ["a denial beside a success word", { code: 200, message: "签到成功", error: { message: "Check-in successful? No, not yet" } }, 0],
    ["a refusal beside the day's statement at depth", { code: 200, message: "失败", data: { code: 400, message: "24小时内仅可领取一次", retry_after: 3600 } }, 3600],
    ["a denial beside the day's statement at depth", { code: 200, message: "Check-in successful? No, not yet", data: { code: 400, message: "24小时内仅可领取一次", retry_after: 3600 } }, 3600],
    ["retry advice beside the day's statement at depth", { code: 200, message: "请稍后再试", data: { code: 400, message: "24小时内仅可领取一次", retry_after: 3600 } }, 3600],
  ]
  for (const [label, body, stated] of cases) {
    for (const status of [200, 400, 409, 500]) {
      const got = await read(body, status)
      assert.equal(got.outcome, "failed", `${label} is a failure over HTTP ${status}, not ${got.outcome}: ${JSON.stringify(body)}`)
      if (!stated) assert.equal(got.until, undefined, `${label} settles no day over HTTP ${status}`)
      else
        assert.ok(
          got.until >= Date.now() + (stated - 120) * 1000 && got.until <= Date.now() + stated * 1000 + 5000,
          `${label} holds the wait it stated over HTTP ${status}: ${got.until}`,
        )
    }
  }
})

test("a body that states code 200 answers alike over the statuses", async () => {
  // The 2xx road reads the body's own code 200 as the business layer saying
  // the attempt landed; the HTTP-error road had no such road and read a bare
  // {code:200} as failed while the same body at HTTP 200 read claimed — the
  // shape "the same body answers alike whatever HTTP status carries it"
  // exists to prevent (2026-12-20 review). A code-less body is still not
  // trusted under an HTTP error: the word alone may be a gateway shell's text,
  // and that stays pinned below.
  const p = await CodarPlugin()
  const read = (body, status) =>
    withFetch(
      {
        "/v1/gettoken": { body: { code: 200, token: 1, agent_token: 0 } },
        "/v1/daily-sign": { body, status },
      },
      async () => p.auth.checkin(auth),
    )
  for (const [label, body] of [
    ["a bare code 200", { code: 200 }],
    ["a code 200 beside a plain word", { code: 200, message: "OK" }],
  ]) {
    for (const status of [200, 400, 409, 500]) {
      const got = await read(body, status)
      assert.equal(got.outcome, "claimed", `${label} is a claim over HTTP ${status}, not ${got.outcome}: ${JSON.stringify(body)}`)
    }
  }
  // A code-less body is still not trusted under an HTTP error: the word (or
  // the flag) alone may be a gateway shell's text, and that stays pinned here
  // and at the other gate (a bare success word under an HTTP error is failed).
  for (const status of [400, 409, 500]) {
    for (const [label, body] of [
      ["a code-less success word", { message: "签到成功" }],
      ["a code-less success flag", { success: true }],
    ]) {
      const codeLess = await read(body, status)
      assert.equal(codeLess.outcome, "failed", `${label} is not a claim over HTTP ${status}, not ${codeLess.outcome}`)
    }
  }
})

test("every reader refuses a 0 under error, not only the check-in and the send", async () => {
  // refusalWithin dropped every 0 because the envelope's own 0 is the send
  // endpoint's success word, so {code:200, error:{code:0}} was a refusal to
  // the check-in and the send and nothing at all to the catalog and the
  // free-model read: the catalog served its list and the free model answered
  // {available:true}, a campaign the claim write would spend (2026-12-20
  // review). The envelope's own 0 stays the send's success word; a 0 under
  // error/detail is a business code that is not 200.
  const { catalogOf, freeModelOf } = testables
  const models = [{ id: "m", context_window: 100, protocol: { type: "openai_chat_completions" } }]
  assert.equal(catalogOf({ code: 200, error: { code: 0 }, data: models }), null, "the catalog refuses it")
  assert.equal(catalogOf({ code: 200, data: models }).length, 1, "and still serves a clean answer")
  assert.equal(freeModelOf({ code: 200, error: { code: 0 }, data: { status: "available", activity_id: "a", free_until: 123 } }), null, "the free model refuses it")
  assert.equal(
    freeModelOf({ code: 200, data: { status: "available", activity_id: "a", free_until: 123 } }).available,
    true,
    "and still answers a clean one",
  )
})

test("a code-less success sentence does not settle the day over an HTTP error", async () => {
  // {message:"签到成功，24小时内仅可领取一次"} is this attempt's claim with
  // the rule appended: the success word comes first, so the wording road must
  // not settle the day as `done` (the 2xx branch's wordsSaid requires the day's
  // own sentence to come first). With no code to carry the claim beside an
  // HTTP error, the pinned rule reads it as failed there and it claims only
  // over HTTP 200 — the same status reading as a bare success word
  // ({message:"签到成功"} is pinned alike at 400/429/500/503 and at 200).
  const p = await CodarPlugin()
  const read = (message, status) =>
    withFetch(
      {
        "/v1/gettoken": { body: { code: 200, token: 1, agent_token: 0 } },
        "/v1/daily-sign": { body: { message }, status },
      },
      async () => p.auth.checkin(auth),
    )
  const over = await read("签到成功，24小时内仅可领取一次", 200)
  assert.equal(over.outcome, "claimed", "a code-less success sentence claims over HTTP 200")
  for (const status of [400, 409, 500]) {
    const got = await read("签到成功，24小时内仅可领取一次", status)
    assert.equal(got.outcome, "failed", `the same sentence settles no day over HTTP ${status}, not ${got.outcome}`)
    assert.equal(got.until, undefined, `and states no wait over HTTP ${status}`)
  }
})

test("an ordinary long account name and an ordinary long model id are not credentials", async () => {
  // The username rule refused any dot-separated segment of 16+ base64url
  // letters, and the model shape rule any 24+ mixed run: an account named
  // "AlexanderHamilton" could not check in, and the vendor's own ids
  // ("DeepSeekR1DistillQwen32BInstruct", "claude-sonnet-4-5-20250929") were
  // dropped from the list and renamed on the card.
  const name = mkToken({ username: "AlexanderHamilton", exp: Math.floor(Date.now() / 1000) + 600 })
  assert.equal(usernameOf(name), "AlexanderHamilton")
  assert.equal(usernameOf(mkToken({ username: "long_normal_user_name" })), "long_normal_user_name")
  assert.equal(usernameOf(mkToken({ username: mkToken({ username: "x", exp: 1 }) })), "", "a username that is itself a JWT is still refused")
  const list = catalogOf({
    code: 200,
    data: [
      { id: "claude-sonnet-4-5-20250929", context_window: 200000, protocol: { type: "openai_chat_completions" } },
      { id: "DeepSeekR1DistillQwen32BInstruct", context_window: 8000, protocol: { type: "openai_chat_completions" } },
    ],
  })
  assert.deepEqual(list.map((m) => m.id), ["claude-sonnet-4-5-20250929", "DeepSeekR1DistillQwen32BInstruct"])
  const card = scrub("签到成功，模型 claude-sonnet-4-5-20250929 可用。", mkToken({ username: "u", exp: 1 }))
  assert.equal(card, "签到成功，模型 claude-sonnet-4-5-20250929 可用。", "a model id in the card's words is not cut")
  assert.equal(scrub("token codar_access_9f3d8e2a1b7c4d5e6f70a1b2 rejected", mkToken({ username: "u", exp: 1 })), "token … rejected", "a mixed secret still is")
})

test("a long id made only of letters and digits is an id, not a secret", async () => {
  // The shape rules cut a 24+ run carrying a digit and a letter. On a card
  // that is the right way to fail — a message loses a word — but a vendor
  // names models exactly like this ("a1b2c3d4e5f6a7b8c9d0e1f2",
  // "0123456789abcdefghijklmn"), and the catalog dropped the record: the whole
  // list, when it was the only one, read as a refused read. A vendor string is
  // judged by what can be named a credential (an sk- key, a Bearer, hex, a
  // JWT, this account's own key); an unlabelled run of letters and digits is
  // what an id is, so it is served.
  const key = mkToken({ username: "u", exp: Math.floor(Date.now() / 1000) + 600 })
  const ids = ["a1b2c3d4e5f6a7b8c9d0e1f2", "0123456789abcdefghijklmn", "qwen2.5-72b-instruct-awq"]
  const rows = ids.map((id) => ({ id, context_window: 1000, protocol: "openai_chat_completions" }))
  const list = catalogOf({ code: 200, data: rows }, key)
  assert.deepEqual(list?.map((m) => m.id), ids, "an ordinary id survives the keyed catalog")
  const p = await CodarPlugin()
  const models = await withFetch({ "/v1/codar/models": { body: { code: 200, data: rows } } }, async () => p.provider.models({ models: {} }, { auth: { type: "api", key } }))
  for (const id of ids) assert.ok(Object.hasOwn(models, id), `the hook serves ${id}`)
  const { exit, after } = await genRun({ body: { code: 200, data: [{ id: ids[0], display_name: "First", context_window: 1000 }] }, token: key })
  assert.equal(exit, 0, "the generator writes the list")
  assert.ok(after?.includes(ids[0]), "and the id is in the file")
  // what can be named a credential still is: an sk- key in an id, a JWT of an
  // earlier sign-in, the account's own token, and the card's own prose (which
  // fails closed on purpose — a lost word there costs nothing).
  assert.equal(catalogOf({ code: 200, data: [{ id: "sk-live-0123456789abcdefghij", context_window: 1000 }] }, key), null, "an sk- key in an id is still dropped")
  assert.equal(catalogOf({ code: 200, data: [{ id: "codar_access_9f3d8e2a1b7c4d5e6f70a1b2", context_window: 1000 }] }, key), null, "a secret that names itself is still dropped")
  assert.equal(catalogOf({ code: 200, data: [{ id: "9f86d081884c7d659a2feaa0c55ad015", context_window: 1000 }] }, key), null, "a bare run of hex is still dropped")
  assert.equal(catalogOf({ code: 200, data: [{ id: mkToken({ username: "old", exp: 1 }), context_window: 1000 }] }, key), null, "another sign-in's JWT is still dropped")
  assert.equal(catalogOf({ code: 200, data: [{ id: `model-${key.slice(5, 25)}`, context_window: 1000 }] }, key), null, "a run of our own token is still dropped")
  assert.equal(scrub("模型 a1b2c3d4e5f6a7b8c9d0e1f2 可用", key), "模型 … 可用", "the card still fails closed")
})

test("a random mixed-case run is not a model id, and an opaque lower-case one still is", async () => {
  // Judging a catalog field by credentialish rather than by the shape pass
  // left one shape served that the old gate dropped: a 24–39 character run
  // with mixed case and a digit, which is how a credential's body is written
  // ("Ab3xY9Qw…" — no vendor names a model that way). A run that reads as an
  // id (all lower case, or words) stays served.
  const key = mkToken({ username: "u", exp: Math.floor(Date.now() / 1000) + 600 })
  const row = (id, name = id) => ({ id, display_name: name, context_window: 1000, protocol: "openai_chat_completions" })
  for (const text of ["Ab3xY9QwAb3xY9QwAb3xY9Qw", "aB3xY9QwAb3xY9QwAb3xY9QwAb3xY9Qw"]) {
    assert.equal(catalogOf({ code: 200, data: [row(text)] }, key), null, `${text.length}: a credential-shaped run is not an id`)
    assert.equal(catalogOf({ code: 200, data: [row("safe-model", text)] }, key)?.[0]?.name, "safe-model", "a credential-shaped run is not a display name")
    const { exit, after } = await genRun({ body: { code: 200, data: [row(text, "Marked"), row("safe-fixture", "Safe Model")] }, token: key })
    assert.equal(exit, 0, "a droppable record leaves a usable fallback")
    assert.ok(after && !after.includes(text), "the credential-shaped id is not persisted")
    assert.ok(after.includes("safe-fixture"), "the ordinary record is persisted")
  }
  // the shapes an id is actually written in are served: lower-case opaque
  // ids, and camelCase words with digits between them
  const ids = ["a1b2c3d4e5f6a7b8c9d0e1f2", "0123456789abcdefghijklmn", "DeepSeekR1DistillQwen32BInstruct", "LongCamelCaseModelIdentifierV2"]
  assert.deepEqual(catalogOf({ code: 200, data: ids.map((id) => row(id)) }, key)?.map((m) => m.id), ids, "an id's own shapes are served")
})

test("catalog fields still reject marked credentials and JWT fragments", async () => {
  const key = mkToken({ username: "u", exp: Math.floor(Date.now() / 1000) + 600 })
  const credentials = [
    "sk-live-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789",
    "Bearer abcdefghijklmnopqrstuvwxyz",
    "api_key=abcdef1234567890",
    "codar_access_abcdefghijklmnop12345",
    "1234567890abcdef1234567890abcdef",
    "0x1234567890abcdef1234567890abcdef",
    "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789.AaBbCcDdEeFfGgHhIiJjKkLlMmNnOoPp",
    "Ab3xY9QwAb3xY9QwAb3xY9QwAb3xY9QwAb3xY9QwAb3xY9Qw",
  ]
  for (const text of credentials) {
    assert.equal(catalogOf({ code: 200, data: [{ id: text, context_window: 1000 }] }, key), null, "a credential is not a request id")
    const body = { code: 200, data: [{ id: "marked-fixture", display_name: text, context_window: 1000 }, { id: "safe-fixture", display_name: "Safe Model", context_window: 1000 }] }
    assert.equal(catalogOf(body, key)?.[0]?.name, "marked-fixture", "a credential is not a display name")
    const { exit, after } = await genRun({ body, token: key })
    assert.equal(exit, 0, "a droppable record leaves a usable fallback")
    assert.ok(after && !after.includes(text), "the credential is not persisted")
    assert.ok(after.includes("safe-fixture"), "the ordinary record is persisted")
  }
})

test("the catalog field echo gate still detects unmarked encoded tokens", () => {
  const key = TOKEN
  const A = "abcdefghijklmnopqrstuvwxyz234567"
  let bits = 0
  let acc = 0
  let base32 = ""
  for (const byte of Buffer.from(key, "latin1")) {
    acc = (acc << 8) | byte
    bits += 8
    while (bits >= 5) {
      bits -= 5
      base32 += A[(acc >> bits) & 31]
    }
  }
  if (bits) base32 += A[(acc << (5 - bits)) & 31]
  for (const text of [Buffer.from(key).toString("hex"), Buffer.from(key).toString("base64url"), base32, base32.slice(0, 90)]) {
    assert.equal(testables.echoesIn([text], key), true, "a token encoding is still an echo")
  }
  assert.equal(testables.echoesIn(["0123456789abcdefghijklmn"], key), false, "an unrelated id is not an echo")
})

test("an encoded echo of the token is cut from the card, folded or not", async () => {
  const key = mkToken({ username: "user_1", exp: Math.floor(Date.now() / 1000) + 600 })
  const b64 = Buffer.from(key).toString("base64url")
  const b64s = Buffer.from(key).toString("base64")
  const hex = Buffer.from(key).toString("hex")
  const fold = (s, n) => s.match(new RegExp(`.{1,${n}}`, "g")).join(" ")
  for (const echo of [b64, b64s, hex, fold(b64, 8), fold(b64s, 20), fold(hex, 16), "b64: " + fold(b64, 10), "xxx" + b64]) {
    const card = signMessage({ code: 500, message: "签到失败 " + echo }, key)
    const left = card.replace(/[^A-Za-z0-9._-]/g, "")
    assert.ok(!left.includes(key.replace(/[^A-Za-z0-9._-]/g, "")) && !left.includes(b64) && !left.includes(hex), "no whole copy of the encoding survives")
  }
  assert.equal(signMessage({ code: 500, message: "签到失败 b64: " + fold(b64, 10) }, key), "签到失败 b64: …", "the encoding is cut whole, the label kept")
})

test("a two-character split with a label on every piece is not served", async () => {
  // Pieces narrower than every window: each record carried two characters,
  // fenced on both sides, and the list put the key back together in order.
  const key = mkToken({ username: "reviewer", exp: Math.floor(Date.now() / 1000) + 600 })
  const pieces = key.match(/[\s\S]{1,2}/g).map((x) => `fence:${x}:fence`)
  assert.ok(splitAcross(pieces, key), "the pieces in order are the key")
  const one = key.split("").map((c) => `[${c}]`)
  assert.ok(splitAcross(one.join(" "), key), "one character a piece too")
  assert.ok(!splitAcross(["The able translator", "Kiwi Lite", "General model atlas", "daily catalog harbor"].join(" "), key), "a list of ordinary names is not")
})

test("a folded base64 echo is found by the generator's encoded gate", async () => {
  const key = mkToken({ username: "reviewer", exp: Math.floor(Date.now() / 1000) + 600 })
  const b64 = Buffer.from(key).toString("base64url")
  const folded = b64.match(/.{1,8}/g).map((x) => `<${x}>`).join("") + "\n" + b64.match(/.{1,12}/g).slice(-5).map((x) => `"${x}"`).join(",")
  assert.ok(decodedCarriesKey(folded, key) || encodedRun(folded, key), "the pieces joined are the encoding")
  assert.ok(!encodedRun("abcdefghijklmnopqrstuvwxyz0123", key), "ordinary letters are not")
})

test("an encoded copy of a token is cut where no key is known", async () => {
  // The --check print and a card cut after getAuth threw have no key to cut
  // by: the shape pass decodes with the header every Codar token starts with,
  // so a base64 copy of a token is still the credential it is, folded or not.
  const enc = Buffer.from(TOKEN).toString("base64")
  const folded = enc.match(/.{1,20}/g).join(" ")
  for (const text of [enc, folded]) {
    const cut = scrubShapes(text, "")
    assert.ok(!cut.includes("ZXlK"), "no part of the encoding survives")
    assert.match(cut, /…/)
  }
  assert.equal(scrubShapes("a message about ZXlK systems", ""), "a message about ZXlK systems", "the word alone is not an encoding")
})

test("a base32 or percent-encoded copy of the token is cut from the card and the catalog", async () => {
  // Encodings a window scan cannot see and the base64/hex decoders do not
  // read: base32 (another alphabet), bytes written as %XX, folded or not.
  const key = TOKEN
  const A = "abcdefghijklmnopqrstuvwxyz234567"
  const b32 = (buf) => {
    let bits = 0
    let acc = 0
    let out = ""
    for (const c of buf) {
      acc = (acc << 8) | c
      bits += 8
      while (bits >= 5) {
        bits -= 5
        out += A[(acc >> bits) & 31]
      }
    }
    return bits ? out + A[(acc << (5 - bits)) & 31] : out
  }
  const B = b32(Buffer.from(key, "latin1"))
  const bytes = [...Buffer.from(key, "latin1")]
  const pct = bytes.map((n, i) => (i % 3 === 0 ? `%${n.toString(16).padStart(2, "0")}` : String.fromCharCode(n))).join("")
  for (const echo of [B, B.match(/.{1,8}/g).join(" "), B.match(/.{1,8}/g).join("\n"), pct]) {
    assert.equal(signMessage({ code: 500, message: "签到失败 " + echo }, key), "签到失败 …", "the card carries no spelling of the token")
    assert.equal(scrubShapes(echo, ""), "…", "nor does a keyless shape pass")
  }
  const records = [
    { id: "a", display_name: B.slice(0, 90), context_window: 1000, protocol: "openai_chat_completions" },
    { id: "b", display_name: pct.slice(0, 90), context_window: 1000, protocol: "openai_chat_completions" },
    { id: "c", display_name: pct.slice(90), context_window: 1000, protocol: "openai_chat_completions" },
  ]
  const list = catalogOf({ code: 200, data: records }, key)
  const names = flatten((list ?? []).map((r) => r.name).join("")).replace(/[^A-Za-z0-9%._-]/g, "")
  assert.ok(!names.includes(B.slice(0, 90)) && !names.includes(pct.slice(0, 90).replace(/[^A-Za-z0-9%._-]/g, "").slice(0, 60)), "no spelling piece is served")
  const { exit, logs } = await genRun({ body: { code: 200, data: [{ id: "x", display_name: pct, context_window: 1000 }] }, token: key })
  assert.equal(exit, 2, "the generator writes nothing")
  assert.match(logs.join("\n"), /part of the account token|could not be cut/)
})

// Twelve full catalog passes over lists of a hundred records and more, each
// one a credential scan of every field: this sits near Bun's five-second
// default and crossed it inside the tarball gate, where the suite runs after
// a pack and an install (measured 2026-12-17: 5.3 s under that load, 1.8 s
// alone). The timeout is the run's, not the machine's — the same budget the
// next test carries.
test("a base32 or percent split across model fields is no catalog", { timeout: 60000 }, async () => {
  // The pieces are shorter than any window, and each field is a plain piece
  // of the encoding (or a piece with prose beside it): the token is there
  // once the pieces are put back together and decoded. The percent splits are
  // cut at widths that also break `%XX` into `%6` and `5`.
  const key = TOKEN
  const A = "abcdefghijklmnopqrstuvwxyz234567"
  const b32 = (buf) => {
    let bits = 0
    let acc = 0
    let out = ""
    for (const c of buf) {
      acc = (acc << 8) | c
      bits += 8
      while (bits >= 5) {
        bits -= 5
        out += A[(acc >> bits) & 31]
      }
    }
    return bits ? out + A[(acc << (5 - bits)) & 31] : out
  }
  const B = b32(Buffer.from(key, "latin1"))
  const pct = [...Buffer.from(key, "latin1")].map((n) => `%${n.toString(16).padStart(2, "0")}`).join("")
  const rows = (encoded, width) =>
    encoded.match(new RegExp(`.{1,${width}}`, "g")).map((piece, i) => ({ id: `m${String(i).padStart(2, "0")}`, display_name: piece, context_window: 1000, protocol: "openai_chat_completions" }))
  const cases = [
    ["base32", rows(B, 8)],
    ["percent", rows(pct, 10)],
    ["percent (12)", rows(pct, 12)],
    ["base32 (labeled)", rows(B, 6).map((r) => ({ ...r, display_name: `fence:${r.display_name}:fence` }))],
    ["percent (ids only)", rows(pct, 12).map((r) => ({ ...r, display_name: `model ${r.id}`, id: r.display_name }))],
    ["base32 (ids, long names)", rows(B, 8).map((r, i) => ({ ...r, id: r.display_name, display_name: `General language model for translators ${i} of the catalog` }))],
    ["base32 (prose after each piece)", rows(B, 8).map((r, i) => ({ ...r, display_name: `${r.display_name} ordinary model description ${i}`.padEnd(150, "x") }))],
    ["percent (prose after each piece)", rows(pct, 10).map((r, i) => ({ ...r, display_name: `${r.display_name} a model with a long description ${i}`.padEnd(150, "x") }))],
  ]
  for (const [label, data] of cases) assert.equal(catalogOf({ code: 200, data }, key), null, `${label}: the pieces in order are the token`)
  // A piece that is itself a window of the token is refused on its own (its
  // name falls back to the record's id), and the pieces left do not reassemble
  // the token: the served text keeps no run of the encoding across the hole.
  const wide = rows(pct, 16)
  const served = catalogOf({ code: 200, data: wide }, key)
  const decoded = (served ?? []).map((r) => r.name).join("").replace(/(?:%[0-9a-fA-F]{2})+/g, (run) =>
    Buffer.from(run.slice(1).split("%").join(""), "hex").toString("latin1"),
  )
  assert.ok(!decoded.includes(key), "the pieces left after a refused window do not spell the token")
  // a split across ids leaves the names clean, so the ids are read too
  const idRows = rows(B, 8).map((r) => ({ id: r.display_name, display_name: `m${r.id}` }))
  assert.equal(catalogOf({ code: 200, data: idRows }, key), null, "the pieces in order are the token, wherever they sit")
  // a piece behind a label in the id ("model-000-ey", two characters): the
  // list's opening is nowhere, and only the field-by-field read sees it.
  for (const [label, spelling] of [["raw", key], ["base32", B], ["percent", pct]]) {
    const data = spelling.match(/.{1,2}/g).map((piece, i) => ({ id: `model-${String(i).padStart(3, "0")}-${piece}`, display_name: `General language model for translators ${i}`, context_window: 1000, protocol: "openai_chat_completions" }))
    assert.equal(catalogOf({ code: 200, data }, key), null, `${label}: labeled two-character ids are the token`)
    // and through the live hook's final gate: the ids a hook would serve
    const p = await CodarPlugin()
    const models = await withFetch({ "/v1/codar/models": { body: { code: 200, data } } }, async () => p.provider.models({ models: {} }, { auth: { type: "api", key } }))
    const suffix = Object.keys(models)
      .filter((id) => id.startsWith("model-"))
      .sort((a, b) => Number(a.split("-")[1]) - Number(b.split("-")[1]))
      .map((id) => id.split("-").slice(2).join("-"))
      .join("")
    assert.ok(!suffix.includes(key.slice(0, 40)) && suffix.length < spelling.length, `${label}: no run of the token is served under the labels`)
  }
  // ordinary models are not a split
  const ordinary = Array.from({ length: 12 }, (_, i) => ({ id: `model-${i}`, display_name: `Model ${i}`, context_window: 1000, protocol: "openai_chat_completions" }))
  assert.equal(catalogOf({ code: 200, data: ordinary }, key).length, 12, "ordinary ids and names are served")
})

// Six generator runs over a token split three ways; each run is a full
// in-process catalog pass, so this sits near Bun's five-second default and
// crossed it under load. The timeout is the run's, not the machine's.
test("the generator writes, checks and prints no split of the token", { timeout: 60000 }, async () => {
  const key = TOKEN
  const A = "abcdefghijklmnopqrstuvwxyz234567"
  const b32 = (buf) => {
    let bits = 0
    let acc = 0
    let out = ""
    for (const c of buf) {
      acc = (acc << 8) | c
      bits += 8
      while (bits >= 5) {
        bits -= 5
        out += A[(acc >> bits) & 31]
      }
    }
    return bits ? out + A[(acc << (5 - bits)) & 31] : out
  }
  const B = b32(Buffer.from(key, "latin1"))
  const pct = [...Buffer.from(key, "latin1")].map((n) => `%${n.toString(16).padStart(2, "0")}`).join("")
  const rows = (encoded, width, pad = "") =>
    encoded.match(new RegExp(`.{1,${width}}`, "g")).map((piece, i) => ({ id: `m${String(i).padStart(2, "0")}`, display_name: piece + (pad ? ` ${pad} ${i}`.padEnd(150, "x") : ""), context_window: 1000, protocol: "openai_chat_completions" }))
  for (const [label, data] of [["base32", rows(B, 8)], ["percent", rows(pct, 10)], ["base32 (padded)", rows(B, 8, "ordinary model description")]]) {
    const gen = await genRun({ body: { code: 200, data }, token: key })
    assert.equal(gen.exit, 2, `${label}: the generator writes nothing`)
    assert.equal(gen.after, null)
    // A file that already carries the pieces prints none of them: --check
    // reads the file's values as one list before its diff lines go out.
    const fileRows = data.map((r) => ({ id: String(r.id).replace(/[^\x20-\x7e]/g, " ").slice(0, 120), name: r.display_name, context: 1000, maxOutput: 0, input: ["text"], output: ["text"], protocol: "openai_chat_completions", reasoning: false }))
    const check = await genRun({
      body: { code: 200, data: data.map((r, i) => ({ ...r, id: `fresh-${i}`, display_name: "fresh" })) },
      seeded: render(sortRows(fileRows)),
      argv: ["--check"],
      token: key,
    })
    assert.equal(check.exit, 2, `${label}: --check refuses instead of printing the pieces`)
    assert.ok(!check.logs.join("\n").includes(data[1].display_name), `${label}: no piece reaches the terminal`)
    assert.match(check.logs.join("\n"), /part of the account token/)
  }
  // a split that alternates between a record's id and its name, the other
  // field carrying prose with a number a reader can restore the order from
  const filler = "ordinary model description ".repeat(4) + "x".repeat(80)
  for (const [label, spelling, width] of [["base32 (alternated)", B, 8], ["percent (alternated)", pct, 10]]) {
    const pieces = spelling.match(new RegExp(`.{1,${width}}`, "g"))
    const data = pieces.map((piece, i) => ({ id: i % 2 ? `filler-${i}` : piece, display_name: i % 2 ? piece + filler : `ordinary-${i} ${filler}`, context_window: 1000, protocol: "openai_chat_completions" }))
    const gen = await genRun({ body: { code: 200, data }, token: key })
    assert.equal(gen.exit, 2, `${label}: the generator writes nothing`)
    assert.equal(gen.after, null)
    const fileRows = data.map((r) => ({ id: String(r.id).replace(/[^\x20-\x7e]/g, " ").slice(0, 120), name: r.display_name, context: 1000, maxOutput: 0, input: ["text"], output: ["text"], protocol: "openai_chat_completions", reasoning: false }))
    const check = await genRun({
      body: { code: 200, data: data.map((r) => ({ ...r, display_name: "fresh" })) },
      seeded: render(sortRows(fileRows)),
      argv: ["--check"],
      token: key,
    })
    assert.equal(check.exit, 2, `${label}: --check refuses instead of printing the pieces`)
    assert.ok(!check.logs.join("\n").includes(data[1].display_name), `${label}: no piece reaches the terminal`)
  }
  // an id a reader can number (m0, m1, … m10) puts the printed lines back in
  // token order even though the file sorts them by letters: --check reads
  // that order too, and prints nothing.
  const numbered = pct.match(/.{1,10}/g).map((piece, i) => ({ id: `m${i}`, display_name: piece, context_window: 1000, protocol: "openai_chat_completions" }))
  const numberedRows = numbered.map((r) => ({ id: r.id, name: r.display_name, context: 1000, maxOutput: 0, input: ["text"], output: ["text"], protocol: "openai_chat_completions", reasoning: false }))
  const numberedCheck = await genRun({
    body: { code: 200, data: numbered.map((r, i) => ({ ...r, id: `fresh-${i}`, display_name: "fresh" })) },
    seeded: render(sortRows(numberedRows)),
    argv: ["--check"],
    token: key,
  })
  assert.equal(numberedCheck.exit, 2, "the numbered order is read too")
  assert.ok(!numberedCheck.logs.join("\n").includes(numbered[1].display_name), "and no piece is printed")
})

test("a model named sk-<words> is a model, not a secret", async () => {
  const key = TOKEN
  const list = catalogOf(
    {
      code: 200,
      data: [
        { id: "sk-whisper-large-v3", display_name: "Whisper Large v3", context_window: 1000, protocol: "openai_chat_completions" },
        { id: "sk-swedish-translation-8b", context_window: 1000, protocol: "openai_chat_completions" },
      ],
    },
    key,
  )
  assert.deepEqual(list.map((m) => m.id), ["sk-whisper-large-v3", "sk-swedish-translation-8b"])
  assert.equal(scrub("key sk-whisper-large-v3 is listed", key), "key sk-whisper-large-v3 is listed", "the name reads on the card")
  assert.equal(scrub("bad sk-abcdefghijklmnopqrstuvwx", key), "bad …", "a key's body still goes")
  assert.equal(scrub("bad sk-proj-Ab3xY9Qw", key), "bad …", "and a mixed-case one")
})

test("a long-name catalog is read inside the host's models budget", { timeout: 30000 }, async () => {
  // 1000 records, names of thousands of characters each: the hook reads each
  // field to the width a served field can carry, so the work is the records'
  // number, not their bytes.
  const words = ["General language model for", "able translator", "DeepSeek model", "long ordinary description"]
  const data = Array.from({ length: 400 }, (_, i) => ({
    id: `long-${String(i).padStart(4, "0")}`,
    display_name: (words[i % 4] + " ").repeat(240).slice(0, 7000),
    context_window: 128000,
    protocol: { type: "openai_chat_completions" },
  }))
  const p = await CodarPlugin()
  const t0 = process.hrtime.bigint()
  const list = await withFetch({ "/v1/codar/models": { body: { code: 200, data } } }, async () => p.provider.models({ models: {} }, { auth: { type: "api", key: TOKEN } }))
  const ms = Number(process.hrtime.bigint() - t0) / 1e6
  assert.equal(Object.keys(list).length, 400, "every record is served")
  assert.ok(ms < 20000, `the hook took ${ms.toFixed(0)} ms against the host's 20 s`)
  assert.ok(!list["long-0000"].name.startsWith("long-"), "a name is served, not blanked")
})

test("the generator refuses a two-character split the live hook already refuses", async () => {
  const key = TOKEN
  const data = key.match(/[\s\S]{1,2}/g).map((piece, i) => ({ id: `m${i}`, display_name: `fence:${piece}:fence`, context_window: 1000, protocol: "openai_chat_completions" }))
  const { exit, logs, after } = await genRun({ body: { code: 200, data }, token: key })
  assert.equal(exit, 2, "the pieces in order are the token: nothing is written")
  assert.match(logs.join("\n"), /part of the account token/)
  assert.equal(after, null)
})

test("the vendor's rate badge is a model's rate, live and in the catalog file", async () => {
  // The vendor states each model's credit multiple as rate_badge ("0.20x");
  // its own client shows it by the model, and magpie reads a plugin model's
  // rate (host.js's rateOf) — the plugin dropped it, so the badge never
  // appeared. A number is what the host documents; the badge's own spelling
  // is accepted too.
  const list = catalogOf(
    {
      code: 200,
      data: [
        { id: "m", display_name: "M", context_window: 1000, protocol: { type: "openai_chat_completions" }, rate_badge: "0.20x" },
        { id: "n", display_name: "N", context_window: 1000, protocol: { type: "openai_chat_completions" }, rate_badge: "1.50x" },
        { id: "o", display_name: "O", context_window: 1000, protocol: { type: "openai_chat_completions" } },
        { id: "p", display_name: "P", context_window: 1000, protocol: { type: "openai_chat_completions" }, rate_badge: "free" },
      ],
    },
    "",
  )
  assert.deepEqual(list.map((m) => m.rate), [0.2, 1.5, 0, 0], "a number for the badge, 0 where none is stated")
  const models = Object.fromEntries(list.map((r) => [r.id, modelOf(r, "https://api.claw.speedai.com/v1")]))
  assert.equal(models.m.rate, 0.2, "the model the host reads carries the rate")
  assert.equal(models.o.rate, 0, "a model without a badge says none")
  // The models hook reads a rate the way every other number here is read: a
  // number or a string that says one. A boolean or an array is not a rate,
  // and Number(true) would have told the host this model costs 1x.
  assert.equal(modelOf({ id: "t", rate: true }, "https://api.claw.speedai.com/v1").rate, 0, "a boolean is not a rate")
  assert.equal(modelOf({ id: "a", rate: [0.8] }, "https://api.claw.speedai.com/v1").rate, 0, "an array is not a rate")
  assert.equal(modelOf({ id: "s", rate: "0.35" }, "https://api.claw.speedai.com/v1").rate, 0.35, "a string that says one still does")
  assert.equal(modelOf({ id: "z", rate: "free" }, "https://api.claw.speedai.com/v1").rate, 0, "and one that does not says none")
  const p = await CodarPlugin()
  const live = await withFetch({ "/v1/codar/models": { body: { code: 200, data: [{ id: "m", display_name: "M", context_window: 1000, rate_badge: "0.20x" }] } } }, async () => p.provider.models({ models: {} }, { auth: { type: "api", key: TOKEN } }))
  assert.equal(live.m.rate, 0.2, "and the live hook serves it")
  // the generator writes the field, and reads its own file back
  const { exit, after } = await genRun({ body: { code: 200, data: [{ id: "m", display_name: "M", context_window: 1000, rate_badge: "0.20x" }] } })
  assert.equal(exit, 0)
  assert.match(String(after), /"rate": 0\.2/, "the embedded catalog keeps it")
  const check = await genRun({ body: { code: 200, data: [{ id: "m", display_name: "M", context_window: 1000, rate_badge: "0.20x" }] }, seeded: after, argv: ["--check"] })
  assert.equal(check.exit, 0, "--check reads the field back")
  // 0 is "not listed", not a rate: a model the vendor does not badge carries
  // no rate key in the file, and a later badge shows up as a change.
  const none = await genRun({ body: { code: 200, data: [{ id: "m", display_name: "M", context_window: 1000 }] } })
  assert.equal(none.exit, 0)
  assert.doesNotMatch(String(none.after), /"rate"/, "a model with no badge is written without rate")
  assert.equal((await genRun({ body: { code: 200, data: [{ id: "m", display_name: "M", context_window: 1000 }] }, seeded: none.after, argv: ["--check"] })).exit, 0, "--check agrees with the file it wrote")
  assert.equal((await genRun({ body: { code: 200, data: [{ id: "m", display_name: "M", context_window: 1000, rate_badge: "0.20x" }] }, seeded: none.after, argv: ["--check"] })).exit, 1, "a badge the file does not carry is a change to regenerate for")
  // a 0 rate is not a rate this script writes, and a file carrying one is a
  // file it cannot compare (a hand edit): exit 2, not "up to date".
  const zero = String(after).replace('"rate": 0.2', '"rate": 0')
  assert.equal((await genRun({ body: { code: 200, data: [{ id: "m", display_name: "M", context_window: 1000, rate_badge: "0.20x" }] }, seeded: zero, argv: ["--check"] })).exit, 2, "a file with rate 0 is refused, not compared")
})

// The vendor's own requests go through the desktop's transport when it is
// there: request() hands it what it hands fetch (the same init), and what it
// answers is the answer. The fetch behind it is never called — a request that
// goes out twice is the one failure this path must not have.
test("a vendor request the desktop's transport answers does not reach fetch", async () => {
  const seen = []
  const answer = { code: 200, data: [] }
  testables.nativeFetch = async (url, init) => {
    seen.push({ url, init })
    return new Response(JSON.stringify(answer), { status: 200, headers: { "Content-Type": "application/json" } })
  }
  try {
    let fetched = 0
    const r = await testables.request("https://api.claw.speedai.com/v1/codar/models", {
      token: TOKEN,
      fetchImpl: async () => {
        fetched++
        return new Response("{}", { status: 200 })
      },
    })
    assert.deepEqual(r, answer)
    assert.equal(fetched, 0, "fetch was called although the native transport answered")
    assert.equal(seen.length, 1)
    assert.equal(seen[0].url, "https://api.claw.speedai.com/v1/codar/models")
    assert.equal(seen[0].init.method, "GET")
    assert.equal(seen[0].init.headers.Authorization, `Bearer ${TOKEN}`)
    assert.equal(seen[0].init.headers["Content-Type"], "application/json")
  } finally {
    testables.nativeFetch = null
  }
})

// A transport that cannot run is not an error: the request is the plugin's
// own fetch, the same call it made before the native path existed.
test("a native transport that cannot run leaves the request to fetch", async () => {
  let asked = 0
  testables.nativeFetch = async () => {
    asked++
    const e = new Error("no binary")
    e.name = "NativeUnavailable"
    throw e
  }
  try {
    const r = await testables.request("https://api.claw.speedai.com/v1/codar/models", {
      token: TOKEN,
      fetchImpl: async (url, init) => {
        assert.equal(init.method, "GET")
        return new Response(JSON.stringify({ code: 200, data: [] }), { status: 200 })
      },
    })
    assert.deepEqual(r, { code: 200, data: [] })
    assert.equal(asked, 1, "the native transport was not asked first")
  } finally {
    testables.nativeFetch = null
  }
})

// An answer that came back is not asked again: a native transport that fails
// mid-request (a reset, a TLS refusal) is that failure, not a signal to send
// the same POST a second time through fetch.
test("a native transport that answers with an error does not fall back", async () => {
  testables.nativeFetch = async () => {
    throw new Error("connection reset")
  }
  try {
    let fetched = 0
    await assert.rejects(
      testables.request("https://api.claw.speedai.com/v1/daily-sign", {
        method: "POST",
        body: { username: "user_1" },
        token: TOKEN,
        fetchImpl: async () => {
          fetched++
          return new Response("{}", { status: 200 })
        },
      }),
      /connection reset/,
    )
    assert.equal(fetched, 0, "a failed request was sent again through fetch")
  } finally {
    testables.nativeFetch = null
  }
})

test("a refusal is the same refusal wherever the gateway put the code", () => {
  // catalogOf and runningActivities read only the envelope's own `code`, so
  // `{code:200, error:{code:500}, data:[…]}` — the wrapper this file pins as
  // real for login and refresh — was served as a model list and as running
  // campaigns, while freeModelOf answered null for the identical body
  // (2026-12-02 review). One shared refusal walk now gates all three.
  const rec = { id: "stale", name: "stale", protocol: { type: "openai_chat_completions" }, context_window: 1000 }
  const act = { free_until: Math.floor(Date.now() / 1000) + 3600, remaining_quota: null, model_ids: ["m"] }
  for (const wrapped of [
    { code: 200, error: { code: 500 }, data: [rec] },
    { code: 200, detail: { code: 500 }, data: [rec] },
    { code: 200, error: { code: 401 }, data: [rec] },
  ]) {
    assert.equal(catalogOf(wrapped), null, `a refused catalog is no list: ${JSON.stringify(wrapped.error ?? wrapped.detail)}`)
  }
  for (const wrapped of [
    { code: 200, error: { code: 500 }, data: [act] },
    { code: 200, detail: { code: 500 }, data: [act] },
  ]) {
    assert.deepEqual(runningActivities(wrapped), [], "a refused activities read draws nothing")
  }
  // and the plain answers are untouched, which is what makes the gate cheap
  assert.equal(catalogOf({ code: 200, data: [rec] }).length, 1, "a healthy catalog still reads")
  assert.equal(runningActivities({ code: 200, data: [act] }).length, 1, "a healthy activities answer still reads")
})


test("a refusal one wrapper deeper is named like the one above it", async () => {
  // The refusal walk finds a refusal five levels down, and the readers that
  // name it read one level: the same body was a refusal to one reader and an
  // empty answer to another — a card with no reason, a dead sign-in that was
  // not marked expired, and a word refusal nobody read at all (2026-12-20
  // review).
  const { refusalOf, errorCodeOf, saidBy, restrictedWithin, catalogOf, freeModelOf } = testables
  const deep = { code: 200, error: { detail: { code: 401, message: "Invalid token" } } }
  const shallow = { code: 200, error: { code: 401, message: "Invalid token" } }
  assert.deepEqual(refusalOf(deep), refusalOf(shallow), "the refusal one wrapper deeper is named the same way")
  assert.equal(refusalOf(deep).signIn, "expired", "a dead sign-in is marked expired wherever the gateway put the 401")
  assert.equal(errorCodeOf({ code: 200, error: { detail: { code: "account_restricted" } } }), "account_restricted", "a word refusal one wrapper deeper is read")
  assert.equal(errorCodeOf({ code: 200, error: { detail: { code: "already_claimed" } } }), "already_claimed", "and so is the day's own word")
  assert.equal(restrictedWithin({ code: 200, error: { detail: { code: "account_restricted" } } }), true, "a restriction one wrapper deeper is a restriction")
  assert.equal(saidBy({ code: 200, error: { detail: { message: "失败" } } }), "失败", "the sentence one wrapper deeper is the vendor's sentence")
  // A dead sign-in beside a day-statement word: the sign-in is dead wherever
  // the gateway put the 401, and the word riding along in the wrapper does
  // not make it alive — the balance, refresh and QR readers lost the status
  // the host marks the account signed out by (2026-12-20 review).
  const mixed = { code: 200, error: { code: 401, message: "Invalid token" }, data: { code: 200, data: { code: "already_claimed" } } }
  assert.equal(refusalOf(mixed).code, "401", "the 401 is named, not the word that came with it")
  assert.equal(refusalOf(mixed).signIn, "expired", "and the sign-in is marked expired")
  // The deep spelling of the pinned restriction-beside-a-day-word body reads
  // like the one above it: the restriction beside the day's word is named,
  // not the day's word (2026-12-20 review).
  const deepMixed = { code: 200, data: { data: { code: "already_claimed", detail: { code: "account_restricted" } } } }
  assert.equal(errorCodeOf(deepMixed), "account_restricted", "the restriction beside the word is named, at depth too")
  assert.equal(errorCodeOf({ code: 200, data: { code: "already_claimed", detail: { code: "account_restricted" } } }), "account_restricted", "and the spelling one level up agrees")
  // A refusal one level down is not buried under a business word two levels
  // down: the client gate at error.detail.code is the refusal, and the day's
  // word inside it is not (2026-12-20 review).
  assert.equal(
    errorCodeOf({ code: 200, error: { detail: { code: "client_not_supported", detail: { code: "already_claimed" } } } }),
    "client_not_supported",
    "the nearer refusal is named",
  )
  assert.equal(
    errorCodeOf({ code: 200, error: { detail: { code: "account_restricted", detail: { code: "already_claimed" } } } }),
    "account_restricted",
    "and so is a restriction",
  )
  // The mirror of the gate body: the day's word at the node's own code and
  // the gate one level inside it. The gate is still the refusal, and the same
  // content in another slot answers the same way (2026-12-20 review).
  assert.equal(
    errorCodeOf({ code: 200, error: { detail: { code: "already_claimed", detail: { code: "client_not_supported" } } } }),
    "client_not_supported",
    "the gate inside the day's word is the refusal",
  )
  assert.equal(
    errorCodeOf({ code: 200, data: { data: { code: "already_claimed", detail: { code: "client_not_supported" } } } }),
    "client_not_supported",
    "and the same content in another slot answers the same way",
  )
  // And a refusal inside the wrapper of a shallow day's word is still named:
  // the day's word is never the refusal while a refusal is present.
  assert.equal(
    errorCodeOf({ code: 200, data: { code: "already_claimed", detail: { detail: { code: "client_not_supported" } } } }),
    "client_not_supported",
    "a refusal inside the day's word's wrapper is still the refusal",
  )
  assert.equal(errorCodeOf({ code: "already_claimed", detail: { code: "account_restricted" } }), "account_restricted", "and a restriction beside the day's word is the restriction")
  const models = [{ id: "m", context_window: 100, protocol: { type: "openai_chat_completions" } }]
  assert.equal(catalogOf({ code: 200, error: { detail: { code: 500 } }, data: models }), null, "and the catalog refuses it")
  assert.equal(freeModelOf({ code: 200, error: { detail: { code: 500 } }, data: { status: "available", activity_id: "a", free_until: 123 } }), null, "and so does the free model")
})

test("the check-in reads a word refusal and a sentence one wrapper deeper", async () => {
  // The word code and the sentence a refusal carried one wrapper down were
  // read by nobody: the check-in answered 「签到成功」 over an
  // account_restricted it was never told about, and the failure line said
  // "HTTP 400" where the vendor said 失败 (2026-12-20 review).
  const p = await CodarPlugin()
  const read = (body, status) =>
    withFetch(
      {
        "/v1/gettoken": { body: { code: 200, token: 1, agent_token: 0 } },
        "/v1/daily-sign": { body, status },
      },
      async () => p.auth.checkin(auth),
    )
  const restricted = await read({ code: 200, error: { detail: { code: "account_restricted" } } })
  assert.equal(restricted.outcome, "failed", "an account restriction is a failure")
  assert.match(restricted.message, /account_restricted/, `the restriction is named: ${restricted.message}`)
  const claimed = await read({ code: 200, error: { detail: { code: "already_claimed" } } })
  assert.equal(claimed.outcome, "done", "the day's own word one wrapper deeper settles the day")
  const gated = await read({ code: 200, error: { detail: { code: "client_not_supported", detail: { code: "already_claimed" } } } })
  assert.equal(gated.outcome, "failed", "a client gate one wrapper deeper is not settled by the day's word inside it")
  assert.match(gated.message, /client_not_supported/, `the gate is named: ${gated.message}`)
  const gatedInside = await read({ code: 200, error: { detail: { code: "already_claimed", detail: { code: "client_not_supported" } } } })
  assert.equal(gatedInside.outcome, "failed", "and the mirror body refuses too")
  assert.match(gatedInside.message, /client_not_supported/, `the gate is named there as well: ${gatedInside.message}`)
  for (const status of [200, 400, 500]) {
    const got = await read({ code: 200, error: { detail: { message: "失败" } } }, status)
    assert.equal(got.outcome, "failed", `a refusal is a failure over HTTP ${status}`)
    assert.equal(got.message, "失败", `the vendor's sentence survives HTTP ${status}, not ${got.message}`)
  }
})


test("the card and the check-in settle the day the same way", async () => {
  // The status row read the codes one level deep, while the check-in read
  // them as deep as the other readers do: a day's word at error.detail.code
  // settled the day for the check-in and not for the card, which offered a
  // claim that was already claimed (2026-12-20 review).
  const p = await CodarPlugin()
  for (const body of [
    { code: 200, error: { detail: { code: "already_claimed" } }, data: { isSigned: false, retry_after: 0 } },
    { code: 200, error: { data: { code: "already_claimed" } }, data: { isSigned: false, retry_after: 0 } },
    { code: 200, error: { code: "already_claimed" }, data: { isSigned: false, retry_after: 0 } },
  ]) {
    const card = await withFetch(
      {
        "/v1/gettoken": { body: { code: 200, token: 1, agent_token: 0 } },
        "/v1/agent/balance": { body: { code: 200, data: { balance: 1 } } },
        "/v1/daily-sign/status": { body },
        "/api/codar/activities/mine": { body: { code: 200, data: [] } },
      },
      async () => p.auth.usage(auth),
    )
    const row = (card.windows ?? []).find((w) => w.name === "每日签到")
    assert.equal(row?.display, "今天已领", `the card settles the day the check-in settled: ${JSON.stringify(row)}`)
    const got = await withFetch(
      {
        "/v1/gettoken": { body: { code: 200, token: 1, agent_token: 0 } },
        "/v1/daily-sign": { body },
      },
      async () => p.auth.checkin(auth),
    )
    assert.equal(got.outcome, "done", "and the check-in says the same")
  }
  const open = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 1, agent_token: 0 } },
      "/v1/agent/balance": { body: { code: 200, data: { balance: 1 } } },
      "/v1/daily-sign/status": { body: { code: 200, data: { isSigned: false, retry_after: 0 } } },
      "/api/codar/activities/mine": { body: { code: 200, data: [] } },
    },
    async () => p.auth.usage(auth),
  )
  const row = (open.windows ?? []).find((w) => w.name === "每日签到")
  assert.equal(row?.display, "今天还没领，现在可以领", "and a day nobody claimed is still offered")
})

test("a word the vendor rewrites is still the day's word, and a refusal beside it is the refusal", async () => {
  // The gateway has rewritten words to upper case on other endpoints, and the
  // check-in's readers and refusalWithin compared the literal spelling:
  // "Already_Claimed" was the day's word to one reader and a refusal to
  // another. A chain whose first word is the day's word and whose refusal
  // sits beside it was read as no refusal at all, so the card settled the day
  // over it (2026-12-20 review).
  const { refusalOf, refusalWithin, errorCodeOf } = testables
  for (const spelling of ["Already_Claimed", "already claimed", "ALREADY-CLAIMED"]) {
    assert.ok(errorCodeOf({ code: 200, data: { code: spelling } }) === spelling, `errorCodeOf keeps ${spelling}`)
  }
  for (const body of [
    { code: "already_claimed", error: { code: "client_not_supported" } },
    { code: "already_claimed", detail: { code: "account_restricted" } },
  ]) {
    assert.notEqual(refusalWithin(body), null, `a refusal beside the day's word is a refusal: ${JSON.stringify(body)}`)
  }
  assert.equal(refusalOf({ code: "client_not_supported", detail: { code: "account_restricted" } }).code, "account_restricted", "the restriction is the refusal named when the body carries one")
  const p = await CodarPlugin()
  for (const spelling of ["Already_Claimed", "already claimed", "ALREADY-CLAIMED"]) {
    const got = await withFetch(
      {
        "/v1/gettoken": { body: { code: 200, token: 1, agent_token: 0 } },
        "/v1/daily-sign": { body: { code: 200, data: { code: spelling, isSigned: false, retry_after: 3600 } } },
      },
      async () => p.auth.checkin(auth),
    )
    assert.equal(got.outcome, "done", `${spelling} is the day's word, not a refusal (${got.message})`)
    const card = await withFetch(
      {
        "/v1/gettoken": { body: { code: 200, token: 1, agent_token: 0 } },
        "/v1/agent/balance": { body: { code: 200, data: { balance: 1 } } },
        "/v1/daily-sign/status": { body: { code: 200, data: { code: spelling, isSigned: false, retry_after: 3600 } } },
        "/api/codar/activities/mine": { body: { code: 200, data: [] } },
      },
      async () => p.auth.usage(auth),
    )
    const row = (card.windows ?? []).find((w) => w.name === "每日签到")
    assert.match(row?.display ?? "", /今天已领/, `${spelling} draws the day as claimed: ${JSON.stringify(row)}`)
  }
  for (const body of [
    { code: "already_claimed", error: { code: "client_not_supported" }, data: { isSigned: false, retry_after: 3600 } },
    { code: 200, data: { error: { code: "already_claimed" }, detail: { code: "client_not_supported" }, isSigned: false, retry_after: 3600 } },
  ]) {
    const got = await withFetch(
      {
        "/v1/gettoken": { body: { code: 200, token: 1, agent_token: 0 } },
        "/v1/daily-sign": { body },
      },
      async () => p.auth.checkin(auth),
    )
    assert.equal(got.outcome, "failed", `the refusal beside the day's word refuses: ${got.message}`)
    assert.match(got.message, /client_not_supported/, `and names the gate: ${got.message}`)
    const card = await withFetch(
      {
        "/v1/gettoken": { body: { code: 200, token: 1, agent_token: 0 } },
        "/v1/agent/balance": { body: { code: 200, data: { balance: 1 } } },
        "/v1/daily-sign/status": { body },
        "/api/codar/activities/mine": { body: { code: 200, data: [] } },
      },
      async () => p.auth.usage(auth),
    )
    assert.equal((card.windows ?? []).some((w) => w.name === "每日签到"), false, "and the card draws no day over a refusal")
  }
})

test("a dead sign-in is marked expired wherever the gateway put the 401", async () => {
  // pointsOf and agentPointsOf took the status from the node's own `code`,
  // which for `{code:200, error:{code:401}}` is the envelope's 200: the
  // usage hook's signedOut(e) never saw a 401, so magpie was never told the
  // account had expired and the card showed the vendor's bare sentence
  // instead of asking for a sign-in (2026-12-02 review).
  for (const body of [
    { code: 200, error: { code: 401 }, message: "Invalid token" },
    { code: 200, detail: { code: 401 }, message: "Invalid token" },
    { code: 200, data: { code: 401 }, message: "Invalid token" },
    // and one wrapper deeper: the same refusal, moved down (2026-12-20
    // review — the refusal walk found it, and the readers that name it read
    // one level, so the card lost the reason and the sign-in was not marked
    // expired)
    { code: 200, error: { detail: { code: 401, message: "Invalid token" } } },
    { code: 200, error: { data: { code: 401, message: "Invalid token" } } },
  ]) {
    await withFetch(
      { "POST /v1/gettoken": { body }, "POST /v1/agent/balance": { body } },
      async () => {
        for (const [name, read] of [["pointsOf", testables.pointsOf], ["agentPointsOf", testables.agentPointsOf]]) {
          await assert.rejects(
            read(TOKEN, "user_1", {}),
            (e) => {
              assert.equal(e.status, 401, `${name} read the refusal's status as ${e.status}, so the host cannot mark the account expired`)
              return true
            },
          )
        }
      },
    )
  }
})

test("a campaign is not claimed without an activity_id to claim it by", () => {
  // The vendor app's rule is "status available AND an activity_id". Dropping
  // `&& named` left the whole suite green, and on that path every check-in
  // POSTs the claim and appends 已领取免费模型, because the per-campaign
  // record is keyed on the id and an empty one is never recorded
  // (found by mutation, 2026-12-02).
  const got = freeModelOf({ code: 200, data: { status: "available" } })
  assert.equal(got.available, false, "an available campaign with no activity_id is not one to claim")
  assert.equal(got.activityId, "")
  assert.equal(freeModelOf({ code: 200, data: { status: "available", activity_id: "a" } }).available, true, "and one that names an id still is")
})

test("a caller that arrives after the last waiter left writes the day itself", async () => {
  // The shared entry stays in the map until its run settles, and its own
  // controller is already aborted once the last waiter has gone. A caller
  // arriving in that window joined the dead write, was handed a cancellation
  // it never asked for, and nobody wrote the day (2026-12-20 review).
  const token = mkToken({ username: "user_late", exp: Math.floor(Date.now() / 1000) + 86400 })
  const p = await CodarPlugin()
  const auth = async () => ({ type: "api", key: token })
  // Which of the two callers registers its entry first is a race on how fast the
  // hook's own awaits run, so the test asks the stub when the write started
  // rather than waiting a fixed time: a 60 ms sleep held on a quiet machine and
  // not under the packed run's load, which is how this turned green under node
  // and red inside the tarball gate (2026-12-22 review).
  let writeStarted
  const started = new Promise((r) => { writeStarted = r })
  await withFetch(
    {
      "POST /v1/gettoken": { body: { code: 200, token: 10 } },
      // The stub answers 150 ms after the cancel rather than at once, which is
      // what a real transport does on an aborted request and is the only way to
      // hold the entry open across the window the test is about.
      "POST /v1/daily-sign": (_url, init) =>
        new Promise((resolve, reject) => {
          writeStarted()
          // A signal that was already aborted when the request was made is
          // answered the way the runtime's fetch answers it, with the same
          // AbortError. Listening for the event alone meant a request made after
          // the cancel was answered as if it had never been cancelled
          // (2026-12-22 review).
          const giveUp = () => setTimeout(() => reject(Object.assign(new Error("aborted"), { name: "AbortError" })), 150)
          let aborted = init?.signal?.aborted === true
          if (aborted) giveUp()
          else init?.signal?.addEventListener("abort", () => { aborted = true; giveUp() }, { once: true })
          setTimeout(
            () =>
              resolve(
                new Response(JSON.stringify({ code: 200, message: "签到成功", data: {} }), {
                  status: 200,
                  headers: { "Content-Type": "application/json" },
                }),
              ),
            aborted ? 400 : 600,
          )
        }),
    },
    async (calls) => {
      const ctl = new AbortController()
      const first = p.auth.checkin(auth, undefined, { signal: ctl.signal })
      await started
      ctl.abort(new Error("the only waiter gave up"))
      const second = await p.auth.checkin(auth, undefined, {})
      const settled = await first
      assert.equal(settled.outcome, "failed", "the caller that cancelled was told it cancelled")
      const posts = calls.filter((c) => c.url.endsWith("/v1/daily-sign"))
      assert.equal(posts.length, 2, `the late caller wrote the day ${posts.length - 1} times of its own`)
      assert.notEqual(second.message, "签到已取消", `a fresh caller was handed someone else's cancel: ${second.message}`)
      assert.equal(second.outcome, "claimed", `and its answer was: ${second.outcome} ${second.message}`)
    },
  )
})

test("one caller's cancel does not decide a shared check-in", async () => {
  // The shared write was handed the first caller's args, so its AbortSignal
  // aborted a POST every waiter was sharing: both callers were told the
  // result was unknown, and a joiner's own cancel was ignored entirely
  // (2026-12-02 review). claimFreeModelsOnce already states the rule.
  const token = mkToken({ username: "user_shared", exp: Math.floor(Date.now() / 1000) + 86400 })
  const p = await CodarPlugin()
  const auth = async () => ({ type: "api", key: token })
  await withFetch(
    {
      "POST /v1/gettoken": { body: { code: 200, token: 10 } },
      // A vendor would not answer a request whose connection was cancelled,
      // and the stub has to behave the same way or the cancel it is here to
      // test reaches nothing: the signal is honoured, as fetch honours it.
      "POST /v1/daily-sign": (_url, init) =>
        new Promise((resolve, reject) => {
          const t = setTimeout(() => resolve(new Response(JSON.stringify({ code: 200, message: "签到成功", data: {} }), { status: 200, headers: { "Content-Type": "application/json" } })), 600)
          init?.signal?.addEventListener("abort", () => {
            clearTimeout(t)
            reject(Object.assign(new Error("aborted"), { name: "AbortError" }))
          }, { once: true })
        }),
    },
    async (calls) => {
      const ctl = new AbortController()
      setTimeout(() => ctl.abort(new Error("the first caller gave up")), 100)
      const [a, b] = await Promise.all([
        p.auth.checkin(auth, undefined, { signal: ctl.signal }),
        p.auth.checkin(auth, undefined, {}),
      ])
      const posts = calls.filter((c) => c.url.endsWith("/v1/daily-sign"))
      assert.equal(posts.length, 1, `the day was written ${posts.length} times`)
      assert.equal(a.outcome, "claimed", `the cancelled caller was told: ${a.message}`)
      assert.equal(b.outcome, "claimed", `the other caller was told: ${b.message}`)
    },
  )
})

test("a refusal that spells the password in character references does not reach the card", async () => {
  // The card's line is scrubbed by value, so a vendor that quotes the password
  // back is cut. A vendor (or anything rewriting the sentence on the way) can
  // spell it as &#115;&#104;… instead: the line then contains no substring
  // that matches, and the password was both displayed and kept by the host.
  // Measured on the previous code: "Password rejected &#115;&#104;…" arrived
  // intact (2026-12-02 review).
  const p = await CodarPlugin()
  const password = "shortpw"
  const spell = (fn) => [...password].map(fn).join("")
  const forms = {
    "character references": spell((c) => `&#${c.codePointAt(0)};`),
    "hex references": spell((c) => `&#x${c.codePointAt(0).toString(16)};`),
    "percent escapes": encodeURIComponent(password),
    plain: password,
  }
  for (const [name, spelled] of Object.entries(forms)) {
    await withFetch(
      { "POST /v1/login": { status: 400, body: { code: 400, message: `Password rejected ${spelled}` } } },
      async () => {
        const out = await p.auth.methods.find((x) => x.label === "科搭账号密码登录").authorize({ username: "user_1", password })
        assert.equal(out.type, "failed", `${name}: a refusal was not a refusal`)
        assert.equal(out.error.includes(password), false, `${name}: the password reached the card`)
        assert.equal(out.error.includes(spelled), false, `${name}: the spelling reached the card`)
      },
    )
  }
})

test("a poll for a code the page replaced does not finish the sign-in", async () => {
  // The page refreshes its code, and a status call made for the old one is
  // still in flight. Its success is another sign-in's token: finishing on it
  // handed the host the previous account, and wait() returned that token
  // (2026-12-02 review). The answer is dropped now.
  const { startSignIn } = await import("../lib/signinpage.mjs")
  let release
  let count = 0
  const page = await startSignIn({
    qrcode: async () => {
      count += 1
      return { scene: `scene-${count}`, qrUrl: `https://api.kuaipaper.com/qr/${count}` }
    },
    status: async (scene) => {
      if (scene === "scene-1") {
        await new Promise((r) => {
          release = r
        })
        return { state: "done", token: "TOKEN-FROM-THE-OLD-CODE", username: "user_old" }
      }
      return { state: "waiting" }
    },
  })
  const post = (path, body) =>
    pageFetch(`${page.url}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
  try {
    await post("qr", {})
    const stale = post("status", { scene: "scene-1" })
    for (let i = 0; i < 100 && typeof release !== "function"; i++) await new Promise((r) => setTimeout(r, 20))
    assert.equal(typeof release, "function", "the first poll never reached the vendor")
    await post("qr", {})
    release()
    const answered = await stale
    assert.equal((await answered.json()).state, "superseded", "the replaced code's answer was acted on")
    const waited = await Promise.race([page.wait(), new Promise((r) => setTimeout(() => r({ state: "pending" }), 500))])
    assert.equal(String(waited?.token ?? "").includes("OLD-CODE"), false, `the old code's token was handed over: ${JSON.stringify(waited)}`)
  } finally {
    page.close()
  }
})

test("a code replaced by another draw tells the page so, instead of waiting forever", async () => {
  // Anything holding the page URL can spend one /qr, and that draw retires the
  // code on the person's screen (the rule the test above pins: the retired
  // code's answer must not be used). Until now the listener answered the
  // person's polls with "waiting" for a scene it would never ask the vendor
  // about again, so scanning the right code reached nothing: wait() stayed
  // pending for the whole TTL and the host said the sign-in was cancelled
  // (2026-12-15 review). The listener now says the code was replaced, and the
  // page draws its own.
  const { startSignIn } = await import("../lib/signinpage.mjs")
  let count = 0
  const asked = []
  const page = await startSignIn({
    qrcode: async () => {
      count += 1
      return { scene: `scene-${count}`, qrUrl: `https://api.kuaipaper.com/qr/${count}` }
    },
    status: async (scene) => {
      asked.push(scene)
      return { state: "waiting" }
    },
  })
  const post = (path, body) =>
    pageFetch(`${page.url}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
  try {
    await post("qr", {})
    assert.equal((await (await post("status", { scene: "scene-1" })).json()).state, "waiting", "the live code answers normally")
    await post("qr", {}) // the script's draw
    const answer = await (await post("status", { scene: "scene-1" })).json()
    assert.equal(answer.state, "superseded", `a retired code answered ${JSON.stringify(answer)}`)
    assert.equal(asked.filter((x) => x === "scene-1").length, 1, "and the vendor is not asked about it again")
    const fresh = await (await post("status", { scene: "scene-2" })).json()
    assert.equal(fresh.state, "waiting", "the new code polls normally")
  } finally {
    page.close()
  }
  // and the page does something about it: the state has its own branch, which
  // redraws rather than painting a sentence
  const html = await (await startSignIn({ qrcode: async () => ({ scene: "s", qrUrl: "https://x/y.png" }), status: async () => ({ state: "waiting" }) })).url
  const text = await (await fetch(html)).text()
  assert.match(text, /got\.state === "superseded"[\s\S]{0,1200}drawQr\(/, "the page redraws when its code was replaced")
  assert.match(text, /superseded > 3/, "and gives up after a bounded number of replaces")
})

test("a credential spelled in character references is cut too", async () => {
  // The window rules read the text as it is, and `&#115;&#104;…` contains no
  // window of the token: it states the credential without ever spelling it, so
  // a vendor that quoted the token through something rewriting text to HTML
  // put it on the card intact (2026-12-02 review). The password path already
  // folds these; this is the same fold where a token is scrubbed.
  const jwt = mkToken({ username: "user_1", exp: Math.floor(Date.now() / 1000) + 3600 })
  const spellings = {
    "decimal references": [...jwt].map((c) => `&#${c.codePointAt(0)};`).join(""),
    "hex references": [...jwt].map((c) => `&#x${c.codePointAt(0).toString(16)};`).join(""),
    "percent escapes": encodeURIComponent(jwt),
    plain: jwt,
  }
  for (const [name, spelled] of Object.entries(spellings)) {
    const p = await CodarPlugin()
    const said = `the vendor refused ${spelled} today`
    const r = await p.auth.checkin(async () => {
      throw Object.assign(new Error(said), {})
    })
    assert.equal(r.message.includes(jwt), false, `${name}: the token reached the card`)
    assert.equal(r.message.includes(spelled), false, `${name}: the spelling reached the card`)
    assert.ok(r.message.includes("…"), `${name}: the sentence was not cut, it was left whole: ${r.message}`)
  }
  // and a sentence with no credential is still itself, not cut
  const p = await CodarPlugin()
  const r = await p.auth.checkin(async () => {
    throw Object.assign(new Error("服务暂时不可用，请稍后再试"), {})
  })
  assert.equal(r.message, "服务暂时不可用，请稍后再试", `an ordinary refusal was rewritten: ${r.message}`)
})

test("a stated 0 refuses, and the vendor's reason still reaches the card", async () => {
  // A stated 0 is the send endpoint's success word, and the shared walk used
  // to skip it everywhere. That let a login answer with an inner code 0 carry
  // a stale token through, while its top-level 0 was refused by the business
  // gate; only the send asks for the 0 reading now (zeroOk), so the other
  // endpoints refuse it at every node (2026-12-20 review). The card still
  // shows the vendor's own reason instead of "there was no token in it"
  // (2026-12-02 review).
  const p = await CodarPlugin()
  await withFetch({ "POST /v1/login": { body: { code: 200, data: { code: 0, message: "账号已被禁用" } } } }, async () => {
    const out = await p.auth.methods.find((x) => x.label === "科搭账号密码登录").authorize({ username: "u1", password: "pw" })
    assert.equal(out.type, "failed")
    // The card reads `e.body`'s sentence (signInFailure), which was already
    // right here; what was not is the error's own message, which is what the
    // IP check and anything reading the refusal directly get.
    assert.equal(out.error, "账号已被禁用", `the card said ${JSON.stringify(out.error)} instead of the vendor's reason`)
  })
  await withFetch({ "POST /v1/login": { body: { code: 200, data: { code: 0, message: "账号已被禁用" } } } }, async () => {
    const e = await testables
      .login("u1", "pw", {
        fetchImpl: async () => new Response(JSON.stringify({ code: 200, data: { code: 0, message: "账号已被禁用" } }), { status: 200, headers: { "content-type": "application/json" } }),
      })
      .catch((x) => x)
    assert.equal(e?.code, "0", `the refusal's stated code was ${JSON.stringify(e?.code)}`)
    assert.equal(e?.message, "账号已被禁用", `the refusal's own message was ${JSON.stringify(e?.message)}`)
  })
  // and an answer that says nothing but the refusal code still gets a line,
  // rather than an empty one: the code it stated is named
  await withFetch({ "POST /v1/login": { body: { code: 200, data: { code: 0 } } } }, async () => {
    const out = await p.auth.methods.find((x) => x.label === "科搭账号密码登录").authorize({ username: "u1", password: "pw" })
    assert.equal(out.type, "failed")
    assert.match(out.error, /code 0|没有令牌|登录/, `an answer with no sentence left ${JSON.stringify(out.error)}`)
  })
  // a body that truly carries no code or sentence still gets the module's own
  await withFetch({ "POST /v1/login": { body: { code: 200, data: {} } } }, async () => {
    const out = await p.auth.methods.find((x) => x.label === "科搭账号密码登录").authorize({ username: "u1", password: "pw" })
    assert.equal(out.type, "failed")
    assert.match(out.error, /没有令牌|登录/, `an empty answer left ${JSON.stringify(out.error)}`)
  })
})

test("every reader refuses the same refusals", () => {
  // The defects this pins were all one shape: each reader decided "is this a
  // refusal" its own way, and the same body was a refusal to one and a
  // success to another — catalog and activities served a stale list while
  // freeModelOf answered null, and the two balance readers read the
  // envelope's 200 where refusalOf read 401 (2026-12-02 review). A table is
  // what makes the next drift visible: a reader that starts disagreeing fails
  // here rather than in the card.
  //
  // The shapes are the envelope's three fields, because that is where a
  // gateway puts a refusal around a payload; the payload is whatever the
  // reader under test reads, so each is built from the same envelope.
  const rec = { id: "m1", name: "m1", protocol: { type: "openai_chat_completions" }, context_window: 1000 }
  const act = { free_until: Math.floor(Date.now() / 1000) + 3600, remaining_quota: null, model_ids: ["m"] }
  const free = { status: "available", activity_id: "a" }
  const envelopes = [
    { code: 200, error: { code: 401 }, message: "Invalid token" },
    { code: 200, error: { code: 500 }, message: "boom" },
    { code: 200, detail: { code: 401 }, message: "Invalid token" },
    { code: 200, detail: { code: 500 }, message: "boom" },
    { code: 401, message: "Invalid token" },
    { code: 500, message: "boom" },
    { code: "account_restricted", message: "restricted" },
  ]
  for (const envelope of envelopes) {
    const said = JSON.stringify(envelope)
    const catalog = catalogOf({ ...envelope, data: [rec] })
    const activities = runningActivities({ ...envelope, data: [act] })
    const model = freeModelOf({ ...envelope, data: free })
    assert.equal(catalog, null, `catalogOf served a refusal as a model list: ${said}`)
    assert.equal(activities.length, 0, `runningActivities served a refusal as running campaigns: ${said}`)
    assert.ok(model === null || model.available === false, `freeModelOf read a refusal as claimable: ${said}`)
  }
  // and a healthy answer is a list to all of them, which is the other half of
  // the same rule: a gate that refuses everything passes the table above
  assert.equal(catalogOf({ code: 200, data: [rec] }).length, 1, "a healthy catalog still reads")
  assert.equal(runningActivities({ code: 200, data: [act] }).length, 1, "a healthy activities answer still reads")
  assert.equal(freeModelOf({ code: 200, data: free }).available, true, "a healthy campaign still reads")
})
test("the deep error/detail spellings refuse for every reader", async () => {
  const { refusalWithin, refusalOf, wechatStatusOf } = testables
  // The 2026-12-20 review's reader findings, one shape each: the refusal walk
  // read three levels under error/detail while deepCodes read five; the
  // nested catalog object was outside the walk; a wrapper's detail word lost
  // to a rate-limit word; the sentence walk stopped one level short; and
  // refusalOf dropped a stated 0 or Infinity, or named one code twice.
  const rec = { id: "m1", name: "m1", protocol: { type: "openai_chat_completions" }, context_window: 1000 }
  const act = { free_until: Math.floor(Date.now() / 1000) + 3600, remaining_quota: null, model_ids: ["m"] }
  const free = { status: "available", activity_id: "a" }
  for (const code of [500, 401, 0, null, "client_not_supported"]) {
    const body = { code: 200, error: { error: { error: { error: { code } } } } }
    const said = JSON.stringify(code)
    assert.ok(refusalWithin(body), `error.error.error.error.code ${said} is a refusal`)
    assert.equal(catalogOf({ ...body, data: [rec] }), null, `catalog served error^4 ${said}`)
    assert.equal(runningActivities({ ...body, data: [act] }).length, 0, `activities served error^4 ${said}`)
    const model = freeModelOf({ ...body, data: free })
    assert.ok(model === null || model.available === false, `free model served error^4 ${said}`)
    const refused = refusalOf(body)
    assert.equal(refused.code, code === 0 || code === null ? "0" : String(code), `refusalOf named error^4 ${said} as ${JSON.stringify(refused.code)}`)
  }
  assert.equal(refusalOf({ code: 200, error: { error: { error: { error: { code: 401 } } } } }).signIn, "expired", "an error^4 401 is a dead sign-in")
  // The fifth level is inside the walk, the same depth deepCodes reads: a
  // regression to four would leave this red while the error^4 rows stay green.
  const deep5 = { code: 200, error: { error: { error: { error: { error: { code: 500 } } } } } }
  assert.ok(refusalWithin(deep5), "error^5 is still a refusal")
  assert.equal(catalogOf({ ...deep5, data: [rec] }), null, "catalog served error^5")
  assert.equal(refusalOf({ code: 200, error: { error: { error: { error: { error: { code: 401 } } } } } }).signIn, "expired", "an error^5 401 is a dead sign-in")
  assert.equal((await import("../lib/internal.mjs")).nestedRefusalCode(deep5), true, "the check-in's nested refusal reads error^5 too")

  // The nested catalog object is the same answer one field over.
  for (const inner of [{ error: { code: 500 } }, { detail: { code: 401 } }, { error: { code: 0 } }, { code: 0 }]) {
    assert.equal(catalogOf({ code: 200, catalog: { ...inner, data: [rec] } }), null, `catalog served ${JSON.stringify(inner)}`)
  }
  assert.equal(catalogOf({ code: 200, catalog: { data: [rec] } })?.length, 1, "a healthy nested catalog still reads")

  // A wrapper's detail/error word is the refusal before its own business word.
  assert.equal(errorCodeOf({ code: "rate_limited", detail: { code: "client_not_supported", message: "gate" } }), "client_not_supported")
  assert.equal(errorCodeOf({ code: "rate_limited", error: { code: "client_not_supported" } }), "client_not_supported")
  assert.equal(errorCodeOf({ code: "client_not_supported", detail: { code: "account_restricted" } }), "account_restricted")

  // The sentence walk reaches the same fourth error level deepCodes does.
  const { failureSaidWithin, deepCodes } = await import("../lib/internal.mjs")
  assert.equal(
    failureSaidWithin({ code: 200, error: { error: { error: { error: { message: "签到失败，请稍后重试" } } } } }),
    true,
    "an error^4 failure sentence was missed",
  )
  const p = await CodarPlugin()
  const deepSaid = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 1, agent_token: 0 } },
      "POST /v1/daily-sign": { body: { code: 200, message: "签到成功", error: { error: { error: { error: { message: "签到失败，请稍后重试" } } } } } },
    },
    async () => p.auth.checkin(async () => ({ type: "api", key: TOKEN })),
  )
  assert.equal(deepSaid.outcome, "failed", `the day was settled beside an error^4 failure: ${JSON.stringify(deepSaid)}`)
  assert.doesNotMatch(deepSaid.message, /签到成功/, "the card drew the success word over the failure")

  // A 404 expiry reads error/detail at every depth, not only the node's own
  // two code fields.
  for (const where of [
    { error: { detail: { code: 404 } } },
    { error: { error: { code: 404 } } },
    { detail: { detail: { code: 404 } } },
  ]) {
    assert.equal(wechatStatusOf({ code: 200, data: { status: "SUCCESS", token: "x", ...where } }).state, "expired", `${JSON.stringify(where)} was not an expiry`)
  }

  // "1e999" is a code, not a word: refusalOf names Infinity, as codeOf reads it.
  assert.equal(errorCodeOf({ code: "1e999" }), "", "a numeric string was read as a business word")
  assert.equal(refusalOf({ code: 1e999 }).code, "Infinity")
  assert.equal(refusalOf({ code: "1e999" }).code, "Infinity")

  // A stated 0 is the code the refusal states, wherever it sits, and a code is
  // named once.
  assert.equal(refusalOf({ code: 200, error: { code: 0 } }).code, "0")
  assert.equal(refusalOf({ code: 200, error: { code: 0, message: "系统繁忙" } }).message, "系统繁忙")
  assert.deepEqual(
    deepCodes({ code: 200, error: { code: 401 } }).map((c) => c.number),
    [401, 200],
    "deepCodes stated the error's code twice",
  )
  assert.deepEqual(
    deepCodes({ code: 200, detail: { code: 401 } }).map((c) => c.number),
    [401, 200],
    "a detail code is read once, before the node's own",
  )
})


test("a client gate on the chat path reads the way the card reads it", async () => {
  // Issue #9: the model test showed the vendor's sentence verbatim —
  // "403 · This login credential is restricted to Codar. Use an API key for
  // other clients." — which reads like a broken sign-in or a dead token, while
  // the usage card answers the same refusal with CLIENT_GATED. The refusal is
  // the same refusal; only the path differed.
  const p = await CodarPlugin()
  const opts = await p.auth.loader(async () => ({ type: "api", key: TOKEN }))
  const gate = { status: 403, body: { message: "This login credential is restricted to Codar. Use an API key for other clients.", code: "client_not_supported" } }
  const answers = await withFetch(
    {
      "POST /v1/chat/completions": gate,
      "POST /v1/chat/other": { status: 403, body: { message: "forbidden" } },
    },
    async () => {
      const gated = await opts.fetch("https://api.kuaipaper.com/v1/chat/completions", { method: "POST", body: "{}" })
      const plain = await opts.fetch("https://api.kuaipaper.com/v1/chat/other", { method: "POST", body: "{}" })
      return { gated, plain }
    },
  )
  assert.equal(answers.gated.status, 403, "the status code is the vendor's, not 200")
  const body = await answers.gated.json()
  assert.match(JSON.stringify(body), /client_not_supported/, "the gate is named")
  assert.match(JSON.stringify(body), /科搭限制登录凭据/, "and the card's own sentence is what it says")
  // a 403 that is not the gate keeps its bytes
  const plain = await answers.plain.json()
  assert.equal(plain.message, "forbidden", "an ordinary 403 was rewritten")
})

test("a streamed answer that names the gate is handed back as the stream it was", async () => {
  // gatedChat reads a body only to decide, and the source says a streamed answer
  // is left alone — but every chat route a test stubs answers JSON, so dropping
  // the event-stream carve-out buffered a live stream and the suite stayed green
  // (2026-12-12 review). Handing back the very Response the vendor produced is
  // what "left alone" means.
  const p = await CodarPlugin()
  const opts = await p.auth.loader(async () => ({ type: "api", key: TOKEN }))
  const original = new Response(
    new ReadableStream({
      start(c) {
        c.enqueue(new TextEncoder().encode('data: {"code":"client_not_supported","message":"restricted"}\n\n'))
      },
    }),
    { status: 403, headers: { "content-type": "text/event-stream" } },
  )
  const res = await withFetch({ "POST /v1/chat/stream": () => original }, async () =>
    opts.fetch("https://api.kuaipaper.com/v1/chat/stream", { method: "POST", body: "{}" }),
  )
  assert.equal(res, original, "a streamed answer is not read to the end to judge it")
  assert.equal(res.status, 403, "and it keeps the vendor's status")
})

test("the same gate on a 429 is the card's sentence too, and stays a 429", async () => {
  // Issue #10: the vendor also quotes the client gate with a different
  // status and a different clause — "Repeated requests from other clients
  // are rate limited." A model test then failed all 22 models with the raw
  // sentence, because gatedChat only looked at 403.
  const p = await CodarPlugin()
  const opts = await p.auth.loader(async () => ({ type: "api", key: TOKEN }))
  const answers = await withFetch(
    {
      "POST /v1/chat/rate-limited": {
        status: 429,
        body: { message: "This login credential is restricted to Codar. Repeated requests from other clients are rate limited.", code: "client_not_supported" },
      },
      "POST /v1/chat/ordinary-429": { status: 429, body: { message: "slow down" } },
    },
    async () => {
      const gated = await opts.fetch("https://api.kuaipaper.com/v1/chat/rate-limited", { method: "POST", body: "{}" })
      const plain = await opts.fetch("https://api.kuaipaper.com/v1/chat/ordinary-429", { method: "POST", body: "{}" })
      return { gated, plain }
    },
  )
  assert.equal(answers.gated.status, 429, "the vendor's status code is kept")
  const gated = await answers.gated.json()
  assert.match(JSON.stringify(gated), /科搭限制登录凭据/, "the gate reads the way the card reads it")
  assert.match(JSON.stringify(gated), /client_not_supported/, "and still names the gate")
  const plain = await answers.plain.json()
  assert.equal(plain.message, "slow down", "an ordinary 429 is not the client gate")
  assert.equal(answers.plain.status, 429)
})

test("a phone number the page sent is cut from a sentence that quotes it back", async () => {
  // The security review of 2026-12-05: `clean` only knew the body of the
  // request that failed, and `/status` carries {scene, tab} — so a QR failure
  // quoting the number the person had typed for the SMS side reached the page
  // and the host's stored sign-in error untouched. Verified then with a
  // listener wired as index.mjs wires it.
  const { startSignIn } = await import("../lib/signinpage.mjs")
  const phone = "13800138000"
  const page = await startSignIn({
    sendCode: async () => {},
    verifyCode: async () => ({ token: TOKEN, username: "user_1" }),
    qrcode: async () => ({ scene: "scene-1", qrUrl: "https://codar-web.speedai.com/qr.png" }),
    status: async () => ({ state: "error", message: `该微信未绑定账号 ${phone}，请先登录` }),
  })
  try {
    const url = new URL(page.url)
    const host = `127.0.0.1:${url.port}`
    const json = (body) => JSON.stringify(body)
    const headers = { Host: host, Origin: `http://${host}`, "Content-Type": "application/json" }
    // the person types the number and asks for a code
    await pageCall(`${page.url}send`, { method: "POST", headers, body: json({ phone, captcha: { lot_number: "l", captcha_output: "c", pass_token: "p", gen_time: "1" } }) })
    const polled = await pageCall(`${page.url}status`, { method: "POST", headers, body: json({ scene: "scene-1", tab: "scan" }) })
    assert.equal(polled.status, 200)
    const answer = JSON.parse(polled.text)
    assert.ok(!answer.message.includes(phone), `the polled sentence still carries the number: ${answer.message}`)
    assert.match(answer.message, /该微信未绑定账号/, "the rest of the sentence is kept")
    const ended = await page.wait()
    assert.ok(!String(ended.error ?? "").includes(phone), `the host's error still carries the number: ${ended.error}`)
  } finally {
    page.close()
  }
})

test("a campaign whose business code says 0 is a refusal to the claim reader too", () => {
  // The code review of 2026-12-05: freeModelOf served
  // `{code:200, data:{code:0, status:"available", activity_id:"a"}}` as
  // available while the balance readers refused the identical shape, and a
  // claim made on it spent a write. Only the send endpoint states 0 as its
  // success word; the shared walk refuses it everywhere now, and this
  // endpoint's own per-node rule still reads the same answer (2026-12-20
  // review). The assertions below hold whichever of the two refuses first.
  assert.equal(freeModelOf({ code: 200, data: { code: 0, status: "available", activity_id: "a" } }), null, "a stated 0 is a refusal")
  assert.equal(freeModelOf({ code: 200, data: { code: 200, status: "available", activity_id: "a" } }).available, true, "and a healthy answer still reads")
  // The whole chain, not only the deepest node: the rule was applied to the
  // node the fields sit in, so an outer 0 vanished and the body was served as
  // a campaign — the same 0 the balance readers and the catalog refuse
  // (2026-12-19 review).
  assert.equal(freeModelOf({ code: 0, data: { status: "available", activity_id: "a1" } }), null, "an outer 0 refuses too")
  assert.equal(freeModelOf({ code: 0, data: { code: 200, status: "available", activity_id: "a1" } }), null, "and one wrapped twice")
})

test("a refusal whose body cannot be read still answers with the vendor's status", async () => {
  // The chat transport reads a 403/429 body once to decide. If that read fails
  // — a body over the native transport's cap is cancelled, not buffered — the
  // original response used to be handed back with a locked stream, so the host
  // could not read the refusal at all (2026-12-05 review).
  const p = await CodarPlugin()
  const opts = await p.auth.loader(async () => ({ type: "api", key: TOKEN }))
  const answers = await withFetch(
    {
      "POST /v1/chat/unreadable": () =>
        new Response(
          new ReadableStream({
            start(c) {
              c.enqueue(new TextEncoder().encode("{"))
              c.error(new Error("the stream was cancelled"))
            },
          }),
          { status: 403, headers: { "content-type": "application/json" } },
        ),
    },
    async () => opts.fetch("https://api.kuaipaper.com/v1/chat/unreadable", { method: "POST", body: "{}" }),
  )
  assert.equal(answers.status, 403, "the vendor's status is kept")
  const said = await answers.json()
  assert.match(said.message, /无法读取/, "and the answer says why there are no words in it")
})

test("the catalog cache evicts the least recently used credential, not the oldest insert", async () => {
  // The comment on catalogCache promises LRU. Map.set on a key that is already
  // there keeps its insertion position, so a refresh for the account on screen
  // still evicted first once the map filled — and deleting the delete-before-
  // set line left all 468 tests green (2026-12-05 test review).
  const p = await CodarPlugin()
  testables.resetCatalogCache?.()
  // One fixture's "too early to renew" note must not answer the next.
  testables.resetEarlyRenewal?.()
  const given = { id: "codar", models: {} }
  const token = (n) => mkToken({ username: `user_${n}`, exp: 9999999999 })
  await withFetch(
    {
      "/v1/codar/models": () =>
        new Response(JSON.stringify({ catalog: { data: [{ id: "new-model", display_name: "New", protocol: { type: "openai_chat_completions" } }] } }), { status: 200, headers: { "Content-Type": "application/json" } }),
    },
    async () => {
      for (let i = 0; i < 16; i += 1) await p.provider.models(given, { auth: { type: "api", key: token(i) } })
      const keys = () => testables.catalogCacheKeys
      assert.equal(keys().length, 16, "the map is full")
      assert.match(keys()[0], /user_0\u0000/, "user_0 is the oldest insert")
      // a held read does not hit the vendor, but it must move the key to the
      // end; otherwise the next insert throws user_0 away, the account just
      // read
      await p.provider.models(given, { auth: { type: "api", key: token(0) } })
      assert.match(keys().at(-1), /user_0\u0000/, "the touched key became the newest")
      await p.provider.models(given, { auth: { type: "api", key: token(16) } })
      assert.equal(keys().length, 16, "still bounded")
      assert.ok(!keys().some((k) => k.includes("user_1\u0000")), "user_1 was evicted, not the just-touched user_0")
      assert.ok(keys().some((k) => k.includes("user_0\u0000")), "user_0 was still held")
    },
  )
})

test("an opaque token's catalog takes no held slot, and is asked for each time", async () => {
  // The read was gated on a username and the write was not: an opaque token
  // was never read back, so every render asked the vendor again, while each
  // read pushed another entry into the LRU and evicted a real account's held
  // catalog (2026-12-19 review).
  const p = await CodarPlugin()
  testables.resetCatalogCache?.()
  // One fixture's "too early to renew" note must not answer the next.
  testables.resetEarlyRenewal?.()
  const given = { id: "codar", models: {} }
  const opaque = "opaque_credential_shape_0123456789abcdef"
  let asked = 0
  await withFetch(
    {
      "/v1/codar/models": () => {
        asked += 1
        return new Response(JSON.stringify({ catalog: { data: [{ id: "new-model", display_name: "New", protocol: { type: "openai_chat_completions" } }] } }), { status: 200, headers: { "Content-Type": "application/json" } })
      },
    },
    async () => {
      await p.provider.models(given, { auth: { type: "api", key: opaque } })
      await p.provider.models(given, { auth: { type: "api", key: opaque } })
      assert.equal(asked, 2, "an opaque token has no name to key a cache on, so it asks each time")
      assert.equal(testables.catalogCacheKeys.length, 0, "and takes no slot from the LRU")
    },
  )
})

test("the account restriction on the chat path is the card's sentence too", async () => {
  // Measured, not imagined: a real chat request on 2026-12-06 answered
  // `403 {"detail":{"code":"account_restricted","message":"API access is
  // restricted. Please contact support."}}`. The card said this in Chinese in
  // five places; the chat path handed the host the vendor's English — the same
  // shape of defect as issue #9, on the third gate the vendor speaks with.
  const p = await CodarPlugin()
  const opts = await p.auth.loader(async () => ({ type: "api", key: TOKEN }))
  const answers = await withFetch(
    {
      "POST /v1/chat/restricted": {
        status: 403,
        body: { detail: { code: "account_restricted", message: "API access is restricted. Please contact support." } },
      },
      "POST /v1/chat/both": {
        status: 403,
        body: { code: "account_restricted", message: "This login credential is restricted to Codar. Use an API key for other clients." },
      },
    },
    async () => {
      const restricted = await opts.fetch("https://api.kuaipaper.com/v1/chat/restricted", { method: "POST", body: "{}" })
      const both = await opts.fetch("https://api.kuaipaper.com/v1/chat/both", { method: "POST", body: "{}" })
      return { restricted, both }
    },
  )
  assert.equal(answers.restricted.status, 403, "the status stays the vendor's")
  const said = JSON.stringify(await answers.restricted.json())
  assert.match(said, /账号 API 访问受限/, `the host was handed the vendor's English: ${said}`)
  assert.match(said, /account_restricted/, "and names which refusal it was")
  // an answer that names both speaks the restriction: its fix is support, not a
  // different client (the order both balance readers keep)
  assert.match(JSON.stringify(await answers.both.json()), /账号 API 访问受限/, "an answer naming both read as the client gate")
})

test("the client gate and the account restriction are read in every sentence field", () => {
  // Both readers walked the wrapper for a word in a `code` field and for the
  // envelope's own `message`, and nothing else: `{code:200, message:"签到成功",
  // detail:{message:"This login credential is restricted to Codar…"}}` was a
  // claim to them and a refusal to the reader that follows `error.message`.
  // Three spellings of one refusal, three answers (2026-12-22 review).
  const { gateWithin, restrictedWithin } = testables
  const gated = "This login credential is restricted to Codar. Use an API key for other clients."
  const held = "API access is restricted. Please contact support."
  for (const [label, slot] of [
    ["message", "message"],
    ["msg", "msg"],
    ["error", "error"],
    ["detail", "detail"],
  ]) {
    assert.equal(gateWithin({ code: 200, [slot]: gated }), true, `the gate in ${label}`)
    assert.equal(restrictedWithin({ code: 200, [slot]: held }), true, `the restriction in ${label}`)
  }
  // one wrapper deeper, where the gateway writes its refusals today
  assert.equal(gateWithin({ code: 200, data: { detail: { message: gated } } }), true, "the gate under data")
  assert.equal(restrictedWithin({ code: 200, data: { error: { message: held } } }), true, "the restriction under data")
  // and a body that says neither is read by neither
  assert.equal(gateWithin({ code: 200, message: "签到成功", detail: { message: "今日已领取" } }), false, "a plain success is not a gate")
  assert.equal(restrictedWithin({ code: 200, message: "签到成功" }), false, "and not a restriction")
})

test("a check-in whose refusal sits beside the success sentence is not a claim", async () => {
  // Reproduced before the fix: the same body answered "failed" with the gate's
  // sentence when the refusal was in `data.detail.message` and a fabricated
  // 签到成功 when it was in `detail.message` — the day settled, magpie stopped
  // asking, and no points arrived (2026-12-22 review).
  const p = await CodarPlugin()
  const gated = "This login credential is restricted to Codar. Use an API key for other clients."
  const held = "API access is restricted. Please contact support."
  for (const [label, body] of [
    ["detail.message", { code: 200, message: "签到成功", detail: { message: gated } }],
    ["error.message", { code: 200, message: "签到成功", error: { message: gated } }],
    ["msg", { code: 200, message: "签到成功", msg: gated }],
  ]) {
    const r = await withFetch(
      { "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } }, "/v1/daily-sign": { body, status: 200 } },
      async () => p.auth.checkin(auth),
    )
    assert.equal(r.outcome, "failed", `${label}: a gate beside the success word is not a claim`)
    assert.match(r.message, /client_not_supported|API key/, `${label}: and it says what to do: ${r.message}`)
  }
  for (const [label, body] of [
    ["detail.message", { code: 200, message: "签到成功", detail: { message: held } }],
    ["error", { code: 200, message: "签到成功", error: { message: held } }],
  ]) {
    const r = await withFetch(
      { "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } }, "/v1/daily-sign": { body, status: 200 } },
      async () => p.auth.checkin(auth),
    )
    assert.equal(r.outcome, "failed", `${label}: a restricted account is not a claim`)
    assert.match(r.message, /账号 API 访问受限/, `${label}: and the fix is support, not a re-login: ${r.message}`)
  }
})

test("the agent balance refuses a body whose business code is a word", async () => {
  // pointsOf has read a word code as a refusal since 2026-12-19; the second
  // wallet did not, so `{code:200, message:"积分不足", data:{balance:77}}` drew
  // an agent figure from an answer the vendor had refused, and the card showed
  // a wallet that is not there (2026-12-22 review, reproduced against both
  // readers side by side: one refused, one answered 77).
  const body = { code: 200, message: "积分不足", error: { code: "insufficient_points" }, data: { balance: 77 } }
  const read = (b) => withFetch({ "/v1/agent/balance": { body: b } }, async () => agentPointsOf(TOKEN, "user_1", {}))
  await assert.rejects(read(body), (e) => {
    assert.equal(e.code, "insufficient_points", "the refusal is the vendor's word")
    assert.match(e.message, /积分不足/, "and the vendor's own sentence")
    return true
  }, "a word code is a refusal")
  // the same reader asks the same question pointsOf does about a dead sign-in:
  // the word carries the status its numeric spelling would have, which is what
  // the card's signed-out road reads
  await assert.rejects(
    read({ code: 200, message: "token invalid", error: { code: "token_invalid" }, data: { balance: 77 } }),
    (e) => {
      assert.equal(e.status, 401, "a word that names a dead sign-in carries its status")
      assert.match(e.message, /登录已过期/, "and the card's sentence, not the vendor's English")
      return true
    },
    "an expiry word is an expiry",
  )
  // and the card does not invent the figure from a refused read: gettoken
  // stated no agent wallet here, so the line reports the general one alone
  const p = await CodarPlugin()
  const card = await withFetch(
    {
      "/v1/gettoken": { body: { code: 200, token: 1200 } },
      "/v1/agent/balance": { body },
      "/v1/daily-sign/status": { body: { code: 200, data: { status: "pending" } } },
      "/v1/codar/activities/mine": { body: { code: 200, data: [] } },
    },
    async () => p.auth.usage(auth),
  )
  // asserted on the field, not on a substring of the whole card: the number 77
  // can appear in a timestamp or a length and made this pass or fail by chance
  // (2026-12-22 re-review)
  assert.match(String(card.balance ?? ""), /1200 点/, "the wallet that was read is on the line")
  assert.ok(!/Agent/.test(String(card.balance ?? "")), `no agent wallet is drawn from the refused answer: ${card.balance}`)
})

test("the run matcher reads a card-sized prefix, not the whole field", () => {
  // A 4 MB field of newlines cost 1.7 s through the matcher while the general
  // reader cost 1 ms on the same text, and one activity answer carries a list of
  // them (measured 2026-12-22: 3.6 s inside the usage hook). The bound is the
  // prefix a card can show; a run inside that prefix is still found.
  const { runMatcher, MAX_SCRUB_CHARS } = testables
  const key = "sk-codar-abcdefghijklmnopqrstuvwxyz012345"
  const match = runMatcher(key)
  const huge = "\n".repeat(4 * 1024 * 1024)
  const at = Date.now()
  const missed = match(huge)
  const took = Date.now() - at
  assert.equal(missed, false, "a field with no run does not match")
  // 1658 ms for the same call without the bound (measured 2026-12-22); the
  // number is the change's evidence, so it is what fails when the bound goes.
  assert.ok(took < 400, `the bound is what made the answer fast: ${took}ms`)
  assert.equal(match(`note: ${key} please`), true, "a run inside the window is still found")
  assert.equal(match(`${"x".repeat(MAX_SCRUB_CHARS + 100)}${key}`), false, "and one past it is not, which is what the bound buys")
})

test("an encoded credential inside a longer field is cut from the field it is in", () => {
  // The keyless path folds every encoded run to an ellipsis and then asks the
  // shape rule where the plain credential sits. The span was taken off the
  // original text and applied to the folded one, so the two disagreed: the cut
  // landed a few characters off and the rest of the credential stayed on the
  // line (2026-12-22 review, re-read 2026-12-22: the first fixture put the
  // encoded copy past the fold's own window, so nothing was ever folded and the
  // test proved nothing). Both spellings sit inside the window here, in one
  // sentence, so the answer is the whole sentence with each of them replaced.
  const b64u = (o) => Buffer.from(JSON.stringify(o)).toString("base64url")
  const jwt = `${b64u({ alg: "HS256", typ: "JWT" })}.${b64u({ username: "user_1", exp: 1999999999 })}.${"S".repeat(43)}`
  const encoded = Buffer.from(jwt).toString("base64")
  const said = testables.scrubShapes(`the gateway answered: ${encoded} then ${jwt}`, "")
  assert.equal(said, "the gateway answered: … then …", `both spellings cut where they sit: ${JSON.stringify(said)}`)
  // A token whose own header is not the one every vendor token starts with is
  // still a credential-shaped JWT: the fold that found only part of its
  // encoding left the base64 tail (and its == padding) of the signature's last
  // bytes on the card (2026-12-22 re-review).
  let other = `${b64u({ alg: "HS384", kid: "k" })}.${b64u({ username: "user_1", exp: 1999999999 })}.${"s".repeat(40)}`
  while (!Buffer.from(other).toString("base64").endsWith("=")) other += "s"
  const padded = Buffer.from(other).toString("base64")
  assert.equal(testables.scrubShapes(`key: ${padded};`, ""), "key: …;", `the whole run goes, its padding with it: ${JSON.stringify(testables.scrubShapes(`key: ${padded};`, ""))}`)
  assert.equal(testables.scrubShapes(padded, ""), "…", `and a bare run with no label does too: ${JSON.stringify(testables.scrubShapes(padded, ""))}`)
  // A run whose fold matched from a label-like prefix and stopped before the
  // encoding did: the base64 tail (and the == padding after it) of the
  // signature's last bytes stayed on the card as 「…SmxMV0o1ZEdWeg==」
  // (2026-12-22 re-review).
  const short = "eyJhbGciOiJIUzI1NiJ9.eyJ1c2VybmFtZSI6InVzZXJfMSJ9.c2lnbmF0dXJlLWJ5dGVz"
  const shortEncoded = Buffer.from(short).toString("base64")
  assert.equal(
    testables.scrubShapes(`x ${shortEncoded} y`, ""),
    "… y",
    `the whole run goes: ${JSON.stringify(testables.scrubShapes(`x ${shortEncoded} y`, ""))}`,
  )
  // and the percent/base32 stage's own tail: the same padding, left by a span
  // that extends over the run a writer left literal
  assert.equal(
    testables.scrubShapes(`bytes: ${shortEncoded} end`, ""),
    "bytes: … end",
    `the run and its padding go: ${JSON.stringify(testables.scrubShapes(`bytes: ${shortEncoded} end`, ""))}`,
  )
})

// hostRow is a model row the way magpie hands one back: the key list its own
// config-model path writes (`out.models[key] = { … }` in host-*.js), not the
// plugin's. A fixture built from `modelOf`'s shape tests a table the host never
// sends, which is how a review's "frozen catalog" probe came out green here and
// red there (2026-12-22 review).
const hostRow = (key, m, cfg = {}) => ({
  id: key,
  providerID: "codar",
  name: m.name ?? key,
  api: { id: m.api?.id ?? key, url: cfg.api ?? m.api?.url ?? "", npm: m.provider?.npm ?? cfg.npm ?? m.api?.npm ?? "@ai-sdk/openai-compatible" },
  cost: m.cost ?? { input: 0, output: 0, cache: { read: 0, write: 0 } },
  limit: { context: 0, output: 0, ...(m.limit ?? {}) },
  options: { ...(m.options ?? {}) },
  headers: { ...(m.headers ?? {}) },
  capabilities: { temperature: true, toolcall: true, input: { text: true }, output: { text: true }, ...(m.capabilities ?? {}) },
  variants: m.variants ?? {},
})
const hostTable = (rows, cfg = {}) => Object.fromEntries(Object.entries(rows).map(([k, m]) => [k, hostRow(k, m, cfg)]))
const vendorList = (records) => new Response(JSON.stringify({ catalog: { data: records } }), { status: 200, headers: { "content-type": "application/json" } })
const vendorRecord = (id, extra = {}) => ({ id, display_name: id, context_window: 2000, input_modalities: ["text"], output_modalities: ["text"], protocol: { type: "openai_chat_completions" }, ...extra })

test("the keys magpie stamps on a row are not read as the person's edits", async () => {
  // The host's row carries `providerID`, and `options`/`variants`/`headers`
  // filled with what it builds when the config names none. None of them is a
  // field this plugin writes, so the diff read all of them as the person's
  // edits and merged them over the vendor's live record — the host's blank
  // standing in for an answer the vendor states (2026-12-22 review).
  const p = await CodarPlugin()
  const listed = CATALOG[0].id
  const given = { id: "codar", models: hostTable({ [listed]: modelOf(CATALOG[0], "https://api.claw.speedai.com/v1") }) }
  const out = await withFetch(
    { "/v1/codar/models": () => vendorList([vendorRecord(listed, { display_name: "Renamed", context_window: 555000, rate_badge: "0.9x" })]) },
    async () => p.provider.models(given, { auth: { type: "api", key: TOKEN } }),
  )
  const row = out[listed]
  assert.equal(row.name, "Renamed", "the vendor's name is the name")
  assert.equal(row.limit.context, 555000, "and its window is the window")
  assert.equal(row.rate, 0.9, "and the credits it lists survive the host's copy")
  for (const stamp of ["providerID", "options", "variants"]) {
    assert.ok(!(stamp in row), `the host's own ${stamp} came back as an edit`)
  }
})

test("a person's own options and variants survive the live refresh", async () => {
  // The host's stamps are skipped only while they are the empty maps it builds:
  // the first cut of that rule dropped whatever a person had put in them, and a
  // table with their settings quietly lost them on the next refresh
  // (2026-12-22 re-review).
  const p = await CodarPlugin()
  const listed = CATALOG[0].id
  const ours = modelOf(CATALOG[0], "https://api.claw.speedai.com/v1")
  const row = {
    ...hostRow(listed, ours, { api: "https://api.claw.speedai.com" }),
    name: "person-name",
    options: { temperature: 0.2 },
    variants: { fast: { reasoning: "high" } },
  }
  const given = { id: "codar", api: "https://proxy.example.test/v1", models: { [listed]: row } }
  const out = await withFetch(
    { "/v1/codar/models": () => vendorList([vendorRecord(listed)]) },
    async () => p.provider.models(given, { auth: { type: "api", key: TOKEN } }),
  )
  assert.deepEqual(out[listed].options, { temperature: 0.2 }, "the person's options are merged, not dropped")
  assert.deepEqual(out[listed].variants, { fast: { reasoning: "high" } }, "and their variants")
  assert.equal(out[listed].name, "person-name", "and their name")
  assert.ok(!("providerID" in out[listed]), "the host's own stamp still does not ride along")
})

test("a model address the plugin wrote follows the provider; one the person wrote stays", async () => {
  // Both rows arrived identical in every other field, and the only difference
  // is who wrote the address. The plugin's own gateway had been read as the
  // person's edit, so moving the provider to a proxy left every model asking
  // the vendor directly (2026-12-22 review).
  const p = await CodarPlugin()
  const listed = CATALOG[0].id
  const ours = modelOf(CATALOG[0], "https://api.claw.speedai.com/v1")
  const proxy = "https://proxy.example.test/v1"
  const asked = (url) => ({ id: "codar", api: proxy, models: { [listed]: { ...hostRow(listed, ours, { api: url }), api: { ...hostRow(listed, ours, {}).api, url } } } })
  const read = (given) => withFetch(
    { "/v1/codar/models": () => vendorList([vendorRecord(listed)]) },
    async () => p.provider.models(given, { auth: { type: "api", key: TOKEN } }),
  )
  // The address a row carries is modelOf's own spelling of the base (the bare
  // host for a chat model, with /v1 for an Anthropic one), so the expectation is
  // derived the same way rather than spelled out here.
  const want = (base) => modelOf(CATALOG.find((m) => m.id === listed), base).api.url
  const written = await read(asked("https://api.claw.speedai.com/v1"))
  assert.equal(written[listed].api.url, want(proxy), "the address the plugin wrote follows the provider")
  // The same gateway in other spellings a person or an older save can give it:
  // the URL parser resolves each of these to the gateway, and a literal match
  // read them as the person's own proxy (2026-12-22 re-review).
  for (const spelling of ["http://api.claw.speedai.com", "https://api.claw.speedai.com./v1", "https://API.CLAW.SPEEDAI.COM/v1/"]) {
    const other = await read(asked(spelling))
    assert.equal(other[listed].api.url, want(proxy), `${spelling} is the gateway too, so the address follows the provider`)
  }
  const person = await read(asked("https://own.example.test/v1"))
  // kept verbatim: an override the person wrote is merged onto the vendor's
  // record as they spelled it, which is what the diff is for
  assert.equal(person[listed].api.url, "https://own.example.test/v1", "the address the person set is theirs")
  // the rest of api is the person's too: dropping the plugin's own address took
  // the whole object with it, and a person's npm edit went with it
  // (2026-12-22 re-review)
  const withNpm = {
    id: "codar",
    api: proxy,
    models: { [listed]: { ...hostRow(listed, ours, { api: "https://api.claw.speedai.com" }), api: { url: "https://api.claw.speedai.com", npm: "@person/pkg" } } },
  }
  const keptNpm = await read(withNpm)
  assert.equal(keptNpm[listed].api.npm, "@person/pkg", "a person's npm field survives the plugin's address being dropped")
  assert.equal(keptNpm[listed].api.url, want(proxy), "and the address follows the provider")
  // and the config hook answers the same two rows the same way: the table it is
  // handed carries the address written on the run before, and the provider's
  // own api says where requests go now
  const entry = (rowUrl) => {
    const row = { ...hostRow(listed, ours, { api: rowUrl }), api: { ...hostRow(listed, ours, {}).api, url: rowUrl }, provider: ours.provider }
    // A second row, under an id the embedded catalog does not know: the vendor
    // added it after the last generation and magpie picked it, so the config hook
    // has no record to merge into — and used to hand it back exactly as found.
    const stray = "codar-vendor-only-9"
    // Its own `api` object: a shallow spread shares the pointer with the listed
    // row, and the merge writes through it, which made this fixture unable to see
    // the branch it is about (2026-12-31 review — a row that cannot fail is a row
    // that proves nothing).
    return { id: "codar", api: proxy, models: { [listed]: row, [stray]: { ...row, id: stray, api: { ...row.api } } } }
  }
  const moved = { provider: { codar: entry("https://api.claw.speedai.com/v1") } }
  await withFetch({}, async () => p.config(moved))
  assert.equal(moved.provider.codar.models[listed].api.url, want(proxy), "the config file moves with the provider too")
  // A catalog row is rewritten to the provider's address; a row the catalog does
  // not know has no record to rewrite from, so what the rule means there is that
  // the address *we* wrote is taken off the row and the host falls back to the
  // provider's own api (apiBase's order, lib/internal.mjs). Handing it back
  // verbatim left the file naming the gateway under a proxy the person set.
  assert.ok(
    !("url" in (moved.provider.codar.models["codar-vendor-only-9"].api ?? {})),
    `a row the catalog does not know loses the address the plugin wrote: ${JSON.stringify(moved.provider.codar.models["codar-vendor-only-9"]?.api)}`,
  )
  assert.ok(
    !JSON.stringify(moved.provider.codar.models["codar-vendor-only-9"]).includes("speedai"),
    "and no gateway spelling rides along in the rest of the row",
  )
  const kept = { provider: { codar: entry("https://own.example.test/v1") } }
  await withFetch({}, async () => p.config(kept))
  assert.equal(kept.provider.codar.models[listed].api.url, "https://own.example.test/v1", "and keeps what the person wrote")
  assert.equal(
    kept.provider.codar.models["codar-vendor-only-9"].api.url,
    "https://own.example.test/v1",
    "and keeps what the person wrote on the row the catalog does not know",
  )
})

test("a table magpie froze is copied, not written into", async () => {
  // The rename is what keeps a credential out of a model name. It used to write
  // onto the rows it was handed: over a frozen table that threw, and the throw
  // was answered by handing the host back the table it came with — the
  // credential under the names the rename exists to remove (2026-12-22 review).
  //
  // The row the host really froze is the one the vendor's list does not carry:
  // a listed id is merged into a fresh record, so writing into it could not
  // throw and the first fixture here never reached the path it names
  // (2026-12-22 re-review).
  const p = await CodarPlugin()
  const echo = { id: "codar", models: { mine: Object.freeze({ ...hostRow("mine", { id: "mine", name: "mine", api: { url: "https://own.example.test/v1" } }), name: TOKEN }) } }
  Object.freeze(echo.models)
  const out = await withFetch(
    { "/v1/codar/models": () => vendorList([vendorRecord(LISTED_ID)]) },
    async () => p.provider.models(echo, { auth: { type: "api", key: TOKEN } }),
  )
  assert.ok(out && typeof out === "object", "the hook answered rather than throwing")
  assert.ok(!JSON.stringify(out).includes(TOKEN.slice(0, 24)), `a piece of the credential is in the answer: ${JSON.stringify(out).slice(0, 120)}`)
  assert.equal(out.mine?.name, "mine", "the name fell back to the id")
  // every host stamp is stripped, not only providerID: the empty options and
  // variants maps are the host's too, and a partial strip passed this test
  // (2026-12-22 re-review)
  assert.ok(!("providerID" in (out.mine ?? {})), "and the host's own stamp did not ride along")
  assert.ok(!("options" in (out.mine ?? {})), "nor its empty options")
  assert.ok(!("variants" in (out.mine ?? {})), "nor its empty variants")
})

test("a catalog the vendor refused is not held for the rest of the window", async () => {
  // The cache cleared itself only for a refusal that arrived as an HTTP status.
  // A 200 whose body states the refusal carries no status for that check, and
  // the model list of a credential the vendor had just retired answered every
  // render for five minutes (2026-12-22 review).
  const p = await CodarPlugin()
  const given = { id: "codar", models: {} }
  let asked = 0
  let refuse = false
  const routes = {
    "/v1/codar/models": () => {
      asked += 1
      return refuse
        ? new Response(JSON.stringify({ code: 401, message: "Invalid token" }), { status: 200, headers: { "content-type": "application/json" } })
        : vendorList([vendorRecord("live-model")])
    },
  }
  await withFetch(routes, async () => {
    const first = await p.provider.models(given, { auth: { type: "api", key: TOKEN } })
    assert.equal(first["live-model"].name, "live-model", "the list was read")
    assert.equal(asked, 1)
    refuse = true
    const second = await p.provider.models(given, { auth: { type: "api", key: TOKEN }, refresh: true })
    assert.equal(asked, 2, "the forced read asked the vendor")
    assert.ok(!Object.hasOwn(second ?? {}, "live-model"), `the live list was not handed back as an answer: ${Object.keys(second ?? {}).join(",")}`)
    await p.provider.models(given, { auth: { type: "api", key: TOKEN } }).catch(() => {})
    assert.equal(asked, 3, "a refused answer leaves nothing held: the next render asks again")
  })
})

test("the older catalog read does not answer as the newer one", async () => {
  // Two reads for one account do overlap: a caller with its own signal never
  // joins another's, and the host asks from more than one place. The write kept
  // whoever landed last, so a slow read of the older list could replace the
  // fresh one and hold it for the rest of the window (2026-12-22 review).
  const p = await CodarPlugin()
  const given = { id: "codar", models: {} }
  let asked = 0
  const routes = {
    "/v1/codar/models": () => {
      asked += 1
      const which = asked
      return which === 1
        ? new Promise((resolve) => setTimeout(() => resolve(vendorList([vendorRecord("older-model")])), 120))
        : vendorList([vendorRecord("newer-model")])
    },
  }
  await withFetch(routes, async () => {
    const a = p.provider.models(given, { auth: { type: "api", key: TOKEN }, signal: new AbortController().signal })
    await new Promise((r) => setTimeout(r, 20))
    const b = p.provider.models(given, { auth: { type: "api", key: TOKEN }, signal: new AbortController().signal })
    await Promise.all([a, b])
    const held = await p.provider.models(given, { auth: { type: "api", key: TOKEN } })
    assert.equal(asked, 2, "the third render was served from the cache")
    assert.ok(held["newer-model"], `the superseded list is the one held: ${Object.keys(held).join(",")}`)
    assert.ok(!held["older-model"], "and the older read did not overwrite it")
  })
})

test("a refusal that read first does not clear the list a newer read held", async () => {
  // The delete on a refusal was fenced by the reset generation only: two reads
  // overlap for one account, the newer one holds a list and the older one lands
  // as a refusal, and the held list went with it — the next render asked the
  // vendor again instead of drawing from what it had (2026-12-22 re-review).
  const p = await CodarPlugin()
  const given = { id: "codar", models: {} }
  let asked = 0
  let releaseRefusal
  const slowRefusal = new Promise((resolve) => {
    releaseRefusal = () => resolve(new Response(JSON.stringify({ code: 401, message: "Invalid token" }), { status: 200, headers: { "content-type": "application/json" } }))
  })
  await withFetch(
    {
      "/v1/codar/models": () => {
        asked += 1
        return asked === 1 ? slowRefusal : vendorList([vendorRecord("newer-model")])
      },
    },
    async () => {
      const older = p.provider.models(given, { auth: { type: "api", key: TOKEN }, signal: new AbortController().signal })
      await new Promise((r) => setTimeout(r, 20))
      const newer = await p.provider.models(given, { auth: { type: "api", key: TOKEN }, signal: new AbortController().signal })
      assert.ok(newer["newer-model"], "the newer read holds its list")
      releaseRefusal()
      await older.catch(() => {})
      const held = await p.provider.models(given, { auth: { type: "api", key: TOKEN } })
      assert.equal(asked, 2, "the list is still held: the older refusal did not clear it")
      assert.ok(held["newer-model"], "and it is the newer list")
    },
  )
})

test("a list that read first does not refill after a newer refusal cleared it", async () => {
  // The other half of the same fence: the older read is a list, the newer one a
  // refusal that clears the held entry, and the older list landing second put
  // itself back into the cache the refusal had just emptied (2026-12-22
  // re-review).
  const p = await CodarPlugin()
  const given = { id: "codar", models: {} }
  let asked = 0
  let releaseList
  const slowList = new Promise((resolve) => {
    releaseList = () => resolve(vendorList([vendorRecord("older-model")]))
  })
  await withFetch(
    {
      "/v1/codar/models": () => {
        asked += 1
        return asked === 1
          ? slowList
          : new Response(JSON.stringify({ code: 401, message: "Invalid token" }), { status: 200, headers: { "content-type": "application/json" } })
      },
    },
    async () => {
      const older = p.provider.models(given, { auth: { type: "api", key: TOKEN }, signal: new AbortController().signal })
      await new Promise((r) => setTimeout(r, 20))
      await p.provider.models(given, { auth: { type: "api", key: TOKEN }, signal: new AbortController().signal }).catch(() => {})
      releaseList()
      await older.catch(() => {})
      await p.provider.models(given, { auth: { type: "api", key: TOKEN } })
      assert.equal(asked, 3, "the next render asks the vendor: the older list did not refill the cache")
    },
  )
})

test("a refusal that fails at the transport does not clear the list a newer read held", async () => {
  // The catch-road delete of a dead sign-in was fenced the same way: a slower
  // read that rejected at the transport level (a 401, not a 200 body) landed
  // after a newer list was held and deleted it, and the next render asked the
  // vendor again; reverting only this line left the two tests above green
  // (2026-12-22 re-review).
  const p = await CodarPlugin()
  const given = { id: "codar", models: {} }
  let asked = 0
  let releaseRefusal
  const slowRefusal = new Promise((resolve) => {
    releaseRefusal = () => resolve(new Response(JSON.stringify({ code: 401, message: "Invalid token" }), { status: 401, headers: { "content-type": "application/json" } }))
  })
  await withFetch(
    {
      "/v1/codar/models": () => {
        asked += 1
        return asked === 1 ? slowRefusal : vendorList([vendorRecord("newer-model")])
      },
    },
    async () => {
      const older = p.provider.models(given, { auth: { type: "api", key: TOKEN }, signal: new AbortController().signal })
      await new Promise((r) => setTimeout(r, 20))
      const newer = await p.provider.models(given, { auth: { type: "api", key: TOKEN }, signal: new AbortController().signal })
      assert.ok(newer["newer-model"], "the newer read holds its list")
      releaseRefusal()
      await older.catch(() => {})
      const held = await p.provider.models(given, { auth: { type: "api", key: TOKEN } })
      assert.equal(asked, 2, "the list is still held: the older transport refusal did not clear it")
      assert.ok(held["newer-model"], "and it is the newer list")
    },
  )
})

test("a code name too long to be one is not a scene, and the QR reader agrees", () => {
  // A 17-kilobyte scene was read as a scene: the page posted it back on every
  // poll, its own listener refused the body, and the refusal was retried
  // forever with the sign-in neither ending nor redrawing (2026-12-22 review).
  const { sceneOf, wechatQrOf, SCENE_MAX } = testables
  const good = "scene_abc"
  assert.equal(sceneOf(good), good)
  assert.equal(sceneOf(" ".repeat(4) + good + "  "), good, "and it is trimmed as it was before")
  assert.equal(sceneOf("s".repeat(SCENE_MAX + 1)), "", "past the bound it is no name")
  assert.equal(sceneOf(""), "")
  const qr = { code: 200, data: { scene: "s".repeat(20000), qr_url: "https://api.kuaipaper.com/qr.png" } }
  assert.equal(wechatQrOf(qr), null, "an answer carrying such a scene is no code at all")
  const held = testables.wechatQrOf({ code: 200, data: { scene: good, qr_url: "https://api.kuaipaper.com/qr.png" } })
  assert.equal(held?.scene, good, "a normal one still is")
})

test("a catalog read that began before a reset does not refill what it cleared", async () => {
  // The suite's fixtures share these module maps, and so does a host that
  // resets one account's held list and reads another's: the write answered only
  // "did I have a shared entry", so an older read landed in the newer cache
  // (2026-12-22 review; the in-flight delete has been fenced by identity since
  // 2026-12-21, and the write is now fenced the same way).
  const p = await CodarPlugin()
  const given = { id: "codar", models: {} }
  let release
  const gate = new Promise((resolve) => { release = () => resolve(vendorList([vendorRecord("late-model")])) })
  await withFetch({ "/v1/codar/models": () => gate }, async () => {
    const started = p.provider.models(given, { auth: { type: "api", key: TOKEN }, signal: new AbortController().signal })
    await new Promise((r) => setTimeout(r, 20))
    testables.resetCatalogCache()
    release()
    const out = await started
    assert.ok(out["late-model"], "the read still answered the caller it belongs to")
    assert.deepEqual(testables.catalogCacheKeys, [], "and held nothing back for the next caller")
  })
})

test("the shared renewal and the shared check-in hold a digest, not the credential", async () => {
  // Both maps live as long as the host process: `renewing` for as long as a
  // renewal is open, the check-in's entry for the write itself. The rule is the
  // one the early-renewal note states, and these two were the last places a
  // token sat in module state verbatim (2026-12-22 review).
  const p = await CodarPlugin()
  let release
  const fresh = mkToken({ username: "user_1", exp: Math.floor(Date.now() / 1000) + 7200 })
  const gate = new Promise((resolve) => {
    release = () => resolve(new Response(JSON.stringify({ code: 200, token: fresh, agent_token: 0 }), { status: 200, headers: { "content-type": "application/json" } }))
  })
  const hex = /^[0-9a-f]{64}$/
  await withFetch(
    {
      "POST /v1/token/refresh": () => gate,
      "/v1/gettoken": { body: { code: 200, token: 500, agent_token: 0 } },
      "/v1/daily-sign": () => new Promise((resolve) => setTimeout(() => resolve(new Response(JSON.stringify({ code: 200, message: "签到成功" }), { status: 200, headers: { "content-type": "application/json" } })), 400)),
    },
    async () => {
      const live = await auth()
      const renewal = p.auth.refresh(live).catch(() => null)
      const claim = p.auth.checkin(async () => ({ type: "api", key: TOKEN })).catch(() => null)
      await new Promise((r) => setTimeout(r, 120))
      const renewals = testables.renewalKeys
      const claims = testables.checkinDigests
      assert.ok(renewals.length >= 1, "the renewal is in flight, so its entry is there")
      assert.ok(claims.length >= 1, "and so is the check-in's")
      assert.ok(renewals.every((k) => hex.test(k)), `a renewal key is not a digest: ${renewals.join(",")}`)
      assert.ok(claims.every((k) => hex.test(k)), `a check-in key is not a digest: ${claims.join(",")}`)
      assert.ok(!renewals.includes(TOKEN) && !claims.includes(TOKEN), "neither map holds the credential")
      release()
      await Promise.all([renewal, claim])
      assert.deepEqual(testables.renewalKeys, [], "the entry goes when the write settles")
      assert.deepEqual(testables.checkinDigests, [], "and so does the check-in's")
    },
  )
})

test("a caller that had already cancelled is not handed the write in flight", async () => {
  // A cancel is the caller's own: the body answers it at its opening line, and
  // join() stops the write when the last waiter leaves. But a caller that
  // cancelled mid-await — magpie aborting a card refresh the person closed, a
  // host whose own budget ran out while the account was being read — joined
  // someone else's write and was handed its 签到成功, and under load this is the
  // ordering the first test's 60 ms window produced by itself. It waits for
  // nothing, and its leaving must not abort the write it never joined
  // (2026-12-22 review).
  const token = mkToken({ username: "user_given_up", exp: Math.floor(Date.now() / 1000) + 86400 })
  const p = await CodarPlugin()
  const auth = async () => ({ type: "api", key: token })
  let releaseWrite
  const held = new Promise((r) => { releaseWrite = r })
  await withFetch(
    {
      "POST /v1/gettoken": { body: { code: 200, token: 10 } },
      "POST /v1/daily-sign": () => held.then(
        () => new Response(JSON.stringify({ code: 200, message: "签到成功", data: {} }), { status: 200, headers: { "content-type": "application/json" } }),
      ),
    },
    async (calls) => {
      try {
        const staying = new AbortController()
        const first = p.auth.checkin(auth, undefined, { signal: staying.signal })
        await new Promise((r) => setTimeout(r, 60))
        // The cancel has to arrive inside the hook's own awaits — reading the
        // sign-in is one of them, and the opening line only sees a signal that
        // was already aborted when the call came in. A host that gives up while
        // the account is being read is the case (this is also the ordering the
        // loaded run produced on its own).
        const slowAuth = async () => {
          await new Promise((r) => setTimeout(r, 40))
          return { type: "api", key: token }
        }
        const gaveUp = new AbortController()
        const pending = p.auth.checkin(slowAuth, undefined, { signal: gaveUp.signal })
        await new Promise((r) => setTimeout(r, 10))
        gaveUp.abort(new Error("the caller was done while the account was read"))
        // The write is released before `pending` is awaited: an implementation
        // that joined the held write (the defect) answers it with that write's
        // 签到成功 instead of hanging until the test's own timeout, so the
        // failure names the sentence that was wrong (2026-12-22 re-review).
        await new Promise((r) => setTimeout(r, 60))
        releaseWrite()
        const second = await pending
        assert.equal(second.outcome, "failed", "the caller that had cancelled got its own answer")
        assert.equal(second.message, "签到已取消", `and named the cancel: ${second.message}`)
        releaseWrite()
        const settled = await first
        assert.equal(settled.outcome, "claimed", "the write the remaining caller waits for still answers")
        assert.equal(calls.filter((c) => c.url.endsWith("/v1/daily-sign")).length, 1, "and the cancelled caller spent no write of its own")
      } finally {
        releaseWrite()
      }
    },
  )
})

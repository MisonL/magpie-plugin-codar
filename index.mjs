// Codar (科搭) for magpie: its models as a provider, its daily check-in, and
// the account's points on the card.
//
// Three things, three endpoints:
//   - Chat: https://api.claw.speedai.com/v1, OpenAI-compatible (the claude
//     family goes through /v1/messages, Anthropic-compatible). The desktop
//     app calls it the same way: the sidecar sets provider.api_base to this
//     address, and the only headers are Authorization, Content-Type and one
//     Go HTTP client User-Agent — plus X-Api-Key and Anthropic-Version on the
//     Anthropic-compatible path, which is what that protocol asks for. The
//     plugin sends the same headers (see the comments on chat.headers and the
//     UA) and does nothing else.
//   - Model catalog: GET /v1/codar/models, returns {object:"list", data:[…]}
//     (there is also the {catalog:{data:[…]}} shape; both are accepted),
//     fields in catalog.mjs (that file is the same data the desktop app
//     caches, kept as a fallback when the endpoint is unreachable).
//   - Check-in: POST https://api.kuaipaper.com/v1/daily-sign, body is
//     {username}, same Bearer token. Returns {code, message, data}: code 200
//     means claimed, code 400 with the once-per-24-hours wording means
//     already claimed today, data.retry_after is the seconds until the next
//     claim.
//   - Points: POST /v1/gettoken {username, token: 0} → {token, agent_token}.
//
// The token is the JWT the desktop app writes into ~/.codar/config.json
// after login (provider.speedai.token); it carries username and exp (7 days
// after login). magpie only stores the copy the plugin hands over; once
// expired it reports 「登录已过期」and the user logs in again. The token
// sign-in method reads that file once at login time when its optional field is
// left empty (read-only, never written), saving the manual copy.


import { createHash } from "node:crypto"
import { CATALOG } from "./lib/catalog.mjs"
import { guardedFetch } from "./lib/guarded.mjs"
// The chat road's header rule is the proxy's own list, read from the file that
// writes it, so a name added on one side cannot silently stop travelling (2027-01-01).
import { keepChatHeaders } from "./lib/native.mjs"
import { MAX_REFUSAL_BODY } from "./lib/internal.mjs"
import {
  ACCOUNT,
  ACCOUNT_RESTRICTED,
  ACTIVITIES_PATH,
  NOT_CLAIMED,
  API,
  CATALOG_PATH,
  CHECKIN_BUDGET_MS,
  CLIENT_GATED,
  ID,
  MAGIC_KEYS,
  MAX_ACTIVITY_WINDOWS,
  MAX_SCRUB_CHARS,
  gluedShape,
  runBounded,
  OPENAI,
  runMatcher,
  SIGN_PATH,
  SIGN_STATUS_PATH,
  TIMEOUT_MS,
  UA_SIDECAR,
  USAGE_BUDGET_MS,
  agentPointsOf,
  apiBase,
  addressIsOurs,
  appToken,
  baseURL,
  catalogOf,
  checkinWaitSecs,
  claimFreeModel,
  cleanText,
  chatFetchOf,
  clientGated,
  codeOf,
  countable,
  wechatQrOf,
  wechatStatusOf,
  WECHAT_QR_PATH,
  WECHAT_STATUS_PATH,
  cut,
  cutKey,
  decodedCarriesKey,
  echoesIn,
  unservableRow,
  echoesKey,
  errorCodeOf,
  expired,
  expiresAt,
  failureSaid,
  failureSaidWithin,
  deepCodes,
  isDayWord,
  refusalAt,
  refusalSaid,
  refusalSaidWithin,
  ALREADY_CLAIMED,
  CLAIM_RULE,
  dayClaimMatch,
  dayClaimNode,
  firstClaimAt,
  successDeniedIn,
  negatedDayClaim,
  negatedAt,
  dayClaimSaid,
  dayOpenSaid,
  sentencesWithin,
  nestedRefusalCode,
  NO_ERRORS,
  gateWithin,
  hidesSecret,
  expiredWord,
  restrictedWord,
  headerWaitOf,
  humanSecs,
  login,
  mergeModel,
  modelOf,
  modelsOf,
  noMagicKeys,
  pointsOf,
  policyRefusal,
  refusalWithin,
  refusedCode,
  refreshToken,
  request,
  restricted,
  restrictedSaid,
  restrictedWithin,
  machineryNamed,
  runningActivities,
  safeTime,
  saidBy,
  saidNo,
  scrub,
  scrubLine,
  scrubShapes,
  splitAcross,
  splitFields,
  secsOf,
  signMessage,
  signStateOf,
  signedOut,
  testables,
  tokenOf,
  unusableKey,
  unwrapped,
  usernameOf,
  whyOf,
} from "./lib/internal.mjs"

// signInResult is a token handed to the host in the shape whose expiry it
// renews: a result that carries `refresh` is kept as an oauth sign-in
// (host.js's save), with expires from the token's own exp. A token that
// states no exp keeps 0, which the host reads as "no renewal due". Without
// this the sign-in is kept as a bare api key and nothing renews it.
//
// The host keeps the sign-in this returns. renewResult is the same shape
// without the completion bump: a renewal is not a sign-in anybody started.
const signedInToken = (token) => ({ type: "success", refresh: token, access: token, expires: expiresAt(token) || 0 })
const signInResult = (token) => signedInToken(token)
const renewResult = signedInToken

// signInFailure says why a password sign-in did not finish, in the user's
// words. The two vendor answers worth telling apart: a 4xx whose body code is
// 201 or a status of ip_verify_required wants an SMS check no plugin can
// pass for the user, and every other refusal is the vendor's own sentence
// (「用户名或密码错误」). The account and password never go into the text: the
// host shows this line, and it must not echo what the user typed.
const signInFailure = (e) => {
  const body = e?.body
  const status = String(body?.status ?? unwrapped(body)?.status ?? "").toLowerCase()
  if (Number(body?.code) === 201 || status === "ip_verify_required") {
    // The vendor stops this account until a person passes its SMS check, and
    // that check needs the temp token from THIS refusal — a credential this
    // module used to keep for the next OAuth page. The host does not tell a
    // plugin which account slot is asking, so that handover could be spent by
    // another account's page and saved under the wrong one (magpie 0.1.4824
    // and 0.1.4940; 2026-11-27 review). It is gone: the check is done in
    // Codar's own app, and the person signs in again with the password.
    return "该账号当前需要短信安全验证：请在科搭 App 中完成验证后，重新用「科搭账号密码登录」登录"
  }
  // A policy refusal is the card's sentence, not the envelope's success
  // word: a 403 that kept 「登录成功」 outside and the restriction or gate
  // sentence one level down told the person they had signed in
  // (2026-12-22 re-review).
  if (restrictedError(e)) return ACCOUNT_RESTRICTED
  if (gatedError(e)) return CLIENT_GATED
  const said = saidBy(body).trim()
  if (said) return said
  return whyOf(e) || "登录失败"
}

// gatedError reads a thrown refusal as the client gate: the word code or the
// sentence the error carries, or — where request() kept only the envelope's
// words — the body's own wrapper chain, which may hold the gate one level
// deeper than saidBy reads. restrictedError is the same two readings for the
// account restriction: the check-in asked them as two separate ifs, which was
// the same question twice (2026-12-22 re-review).
const gatedError = (e) => clientGated(e?.code, e?.message) || gateWithin(e?.body)
const restrictedError = (e) => restricted(e) || restrictedWithin(e?.body)

// chatTransport is the fetch the host is handed for chat. magpie runs a
// loader's fetch in place of its own (host.js: `typeof o.fetch === "function"
// ? o.fetch : fetch`), so answering one here sends the conversation through
// the same Go proxy the card's requests use — the desktop's TLS and HTTP shape
// instead of Bun's — and hands the answer back as a stream while it arrives.
// A platform without the binary, or a module that cannot load, ends at the
// ordinary fetch: chat must not fail because the native path is missing, and
// native.mjs's chatFetch already falls back on its own for the cases it can
// see. This is the second chance, not a second transport. Both agree on the
// redirect rule: the proxy, or guarded.mjs's fetch in its place (guarded.mjs
// says why the conversation's credential must not follow a Location).
// gatedChat turns the vendor's client gate into the sentence the card already
// uses. The chat path handed the refusal to the host as it came, so a model
// test read "403 · This login credential is restricted to Codar. Use an API
// key for other clients." — which names a broken sign-in or a dead token to
// anyone who does not know the vendor's wording, while the usage card answers
// the same refusal with CLIENT_GATED (issue #9). The same sentence also comes
// back on 429, with "Repeated requests from other clients are rate limited."
// instead of the API-key clause, and a model test then failed all 22 models
// with the vendor's raw words (issue #10). The status is the vendor's in both
// cases — a 429 stays a 429 — but the words are the card's. Only an answer
// whose body names the gate is rewritten; every other answer keeps its bytes,
// its status and its headers. The body is read once to decide, so a refusal is
// the only thing this buffers, and a streamed answer is left alone.
const CHAT_GATE_STATUS = new Set([403, 429])
const gatedChat = async (res, carry = (fresh) => fresh) => {
  if (!CHAT_GATE_STATUS.has(res?.status)) return res
  const type = res.headers?.get?.("content-type") ?? ""
  // `event-stream` joins the readable types here on purpose. The carve-out that left
  // it alone was written to protect a real assistant stream from being buffered — but
  // this function is only reached with a refusal status, and a 403 that merely *claims*
  // to be a stream was handed to the host untranslated: the vendor's English sentence
  // reached the person's error line while the card said the same thing in Chinese
  // (2027-01-01 review). A working stream is a 200, and this line never sees one.
  // The allow-list was the first cut and the re-review walked straight past it: a 403
  // with no content-type, with `application/xml`, or with `application/octet-stream`
  // was handed back untranslated, and the same key-and-phone sentence the last round
  // fixed arrived whole (2027-01-01, measured through a loopback listener). A refusal
  // has no payload anyone asked for, so the road now reads everything it is given and
  // only a type that names a *container* is left alone — buffering a multipart body or
  // an image to look for a sentence would destroy it for the price of a guess, and none
  // of those has ever been seen on this path.
  // Anchored on purpose. A substring test passed `application/zipper`, `application/pdfs`
  // and `application/pdf2` through unscrubbed, because they merely *start* with a container
  // name (2027-01-01 review) — an allow-list is a deny-list wearing a hat, and this one was
  // wearing it twice. A media type is one token, so the token is compared, not searched.
  const stated = type.split(";")[0].trim().toLowerCase()
  const prefix = /^(?:multipart|image|audio|video|font)\//
  const sealed = /^(?:application|font)\/(?:pdf|zip|gzip|x-gzip|protobuf|grpc|wasm|zip-compressed|x-compress(?:ed)?|bzip2|x-bzip2|x-zip-compressed|7z-x-7z-compressed|vnd\.rar|x-tar)$/
  if (prefix.test(stated) || sealed.test(stated)) return res
  let text
  try {
    text = await res.text()
  } catch {
    // the body was already being read (or refused as too large by the native
    // transport), so handing the original response back would hand the host a
    // locked stream it cannot read at all. A short answer with the vendor's
    // status is more use than a body nobody can open (2026-12-05 review).
    return new Response(JSON.stringify({ message: `厂商以 ${res.status} 拒绝，应答无法读取` }), {
      status: res.status,
      statusText: res.statusText,
      headers: { "content-type": "application/json" },
    })
  }
  // The gates below read the front of the answer, as every refusal road does; the body
  // itself is only ever rewritten whole, so a body past the read reach is never sliced into
  // what is then handed on as if it were the vendor's (2027-01-01 review: the old 64 KiB
  // slice did exactly that, moving the damage this round removed at 8 KiB out to 64 KiB).
  const said = text.slice(0, MAX_REFUSAL_BODY)
  // The account restriction speaks first when an answer names both: its fix is
  // the vendor's support, and it is the order both balance readers keep. A real
  // chat request answered `403 {"detail":{"code":"account_restricted"}}` on
  // 2026-12-06 and the host was handed the vendor's English sentence while the
  // card said the same thing in Chinese (2026-12-06 review).
  const restrictedHere = restrictedSaid(said)
  if (!restrictedHere && !clientGated("", said)) {
    // The promise on this road is "every other answer keeps its bytes", and it still
    // holds for everything that is not a credential or a personal number: the vendor's
    // own 403/429 sentence quotes the key it refused ("invalid api key sk-…", a phone in
    // a rate-limit line), and magpie draws an error line from this body, so the same
    // shape cut every other refusal site applies is applied here (2027-01-01 review).
    // Benign bytes come back byte for byte, up to the reach the pass is given: the road
    // widens `scrubShapes` to MAX_REFUSAL_BODY rather than windowing it, because a window
    // cut and re-joined puts a token straddling the boundary back together whole
    // (2027-01-01 review, measured on a minified answer with no whitespace in reach).
    const hidden = gluedShape(said)
    // A body whose only credential-shaped run has no marker is the case `gluedShape` cannot
    // name (see `runBounded`): a bare hex run glued between letters is left whole by the
    // anchored arms, and the road that ships it "rewritten" ships the key. The quote rule is
    // asked of the whole answer here, so the same sentence that refuses to quote an
    // un-boundable run also refuses to ship it (2027-01-01 re-review, measured).
    const unbound = hidden || (runBounded(said) ? 0 : 1)
    if (text.length > MAX_REFUSAL_BODY || unbound) {
      // Past the reach there is no honest rewrite: the body is dropped for a sentence built
      // from what *was* read. Scrubbed first, then `cleanText` — the order is the rule
      // AGENTS.md states, since `cleanText` knows no token (2027-01-01 review).
      // The sentence is this road's last chance to leak: `why` is text the pass could not
      // bound, so a key glued inside its first 120 characters would reach the card inside
      // the very message that replaces the body (2027-01-01 re-review, measured on a 300 KB
      // answer whose head carried one). The same question is asked of it; if it fails, quote
      // nothing and say so.
      const head = cleanText(scrubShapes(text.slice(0, MAX_SCRUB_CHARS)))
      const why = gluedShape(head) || !runBounded(head) ? "应答含无法判断的凭据形状" : (head || "应答无法整段读取，未读")
      const headers = new Headers(res.headers)
      headers.set("content-type", "application/json")
      headers.delete("content-encoding")
      headers.delete("content-length")
      const note = hidden ? `应答里有一段 ${hidden} 个字符无法判断，未读`
        : unbound ? "应答里有一段无法定界的字符，未读" : "应答过长，未读"
      return carry(new Response(JSON.stringify({ error: { message: `厂商以 ${res.status} 拒绝，${note}（${why}）` }, message: `厂商以 ${res.status} 拒绝，${note}（${why}）` }), {
        status: res.status,
        statusText: res.statusText,
        headers,
      }))
    }
    const shown = scrubShapes(said, "", MAX_REFUSAL_BODY)
    const headers = new Headers(res.headers)
    // Two headers describe the bytes this function has now changed. `res.text()`
    // hands back *decoded* text, so a `content-encoding: gzip` answer rewritten as a
    // Response is a plaintext body still announcing itself as gzipped; and any cut
    // below moves the length. Both were measured through the wrapper (2027-01-01).
    headers.delete("content-encoding")
    headers.delete("content-length")
    return carry(new Response(shown, { status: res.status, statusText: res.statusText, headers }))
  }
  const body = restrictedHere
    ? JSON.stringify({
        error: { message: ACCOUNT_RESTRICTED, type: "account_restricted", code: "account_restricted" },
        message: ACCOUNT_RESTRICTED,
      })
    : JSON.stringify({
        error: { message: CLIENT_GATED, type: "client_not_supported", code: "client_not_supported" },
        message: CLIENT_GATED,
      })
  const headers = new Headers(res.headers)
  headers.set("content-type", "application/json")
  // The rewritten body is neither the vendor's length nor still encoded (see above).
  headers.delete("content-encoding")
  headers.delete("content-length")
  return carry(new Response(body, { status: res.status, statusText: res.statusText, headers }))
}

// The fallback road asks the same question the proxy road answers with `FORWARDED`, and
// the answer lives in native.mjs beside that list — chatFetch's own non-official branch
// filters there too, so both entry points into the no-build road agree (2027-01-01).
const chatTransport = async (url, init) => {
  const send = await chatFetchOf()
  if (!send) return gatedChat(await guardedFetch(url, keepChatHeaders(init)))
  const res = await send(url, init)
  // `send` is `chatFetch` itself when a transport exists, and the marking lives with
  // the table it writes, so the answer survives the rewrite below it.
  const carry = (fresh) => (send.carryTransport ? send.carryTransport(fresh, res) : fresh)
  return gatedChat(res, carry)
}

// claimedCampaigns and claimingCampaign hold the free-model claim down to one
// write per campaign per process: the key is the account and the activity the
// vendor named, and an in-flight claim is shared rather than repeated. Memory
// only — a restarted magpie asks the vendor again and follows its answer.
const claimedCampaigns = new Set()
const claimingCampaign = new Map()
// checkinInFlight is the same idea for the day's own write: one POST per
// account at a time in this process, shared rather than repeated
// (2026-11-29 review).
const checkinInFlight = new Map()
// renewing is the same idea for a token's renewal. Two requests that both find
// the token due share one POST /v1/token/refresh; the entry goes when it
// settles, so the next renewal is a new one (2026-12-02 review).
const renewing = new Map()
// earlyRenewals remembers, for a short while, a token the vendor said is too
// early to renew. The host renews at a five-minute lead and calls the hook
// from every request that finds the token due, so without this a renewal
// window cost one guaranteed-refused POST per request. The entry is dropped
// when the token changes or another failure happens (2026-12-20 review).
// It is keyed by a digest of the token, not the token itself: this map lives
// as long as the host process, and a credential left in a module-level Map
// is one more copy to keep out of memory (2026-12-21 review).
const earlyRenewals = new Map()
const EARLY_RENEWAL_MS = 60 * 1000
// tokenKey is the credential's digest: every module-level map that lives as
// long as the host process is keyed by it rather than by the token itself, so
// one more copy of a credential is not what keeps the entry (2026-12-21
// review; renewing and the check-in entry joined on 2026-12-22).
const tokenKey = (token) => createHash("sha256").update(String(token)).digest("hex")
const rememberEarly = (token) => {
  const now = Date.now()
  for (const [k, at] of earlyRenewals) if (now - at >= EARLY_RENEWAL_MS) earlyRenewals.delete(k)
  if (earlyRenewals.size >= 16) earlyRenewals.delete(earlyRenewals.keys().next().value)
  earlyRenewals.set(tokenKey(token), now)
}
// The suite makes several hooks on one token in a row; a refused-early note
// from one fixture must not answer the next one.
testables.resetEarlyRenewal = () => earlyRenewals.clear()

// catalogCache holds the vendor's model list per account for a few minutes.
// The host draws the provider list more often than the vendor adds a model,
// and each read is a round trip the card waits for.
const catalogCache = new Map()
// A concurrent render that misses the same key shares one read rather than
// sending the vendor two catalog requests: the host draws the provider list
// from more than one place at once (2026-12-21 review).
const catalogInFlight = new Map()

// sameValue is deep equality for the plain data a config model is made of:
// objects, arrays, strings, numbers, booleans and null, with no cycles.
const sameValue = (a, b) => {
  if (a === b) return true
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => sameValue(v, b[i]))
  }
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false
  const ak = Object.keys(a)
  const bk = Object.keys(b)
  return ak.length === bk.length && ak.every((k) => Object.hasOwn(b, k) && sameValue(a[k], b[k]))
}

// HOST_OWNED is what magpie writes onto a model row itself rather than what the
// person wrote: host.js's config-model path stamps `providerID` on every row and
// fills `options` and `variants` with the empty maps it builds when the config
// names none. None of the three is a field this plugin writes (modelOf emits no
// such key), so the diff below read them as the person's edits and merged them
// over the vendor's live record — the host's blank standing in for what the
// vendor states (2026-12-22 review, against host-5611f4e261ee.js's
// `out.models[key] = { … }`).
//
// The two maps are the host's only while they are empty: a person who filled
// `options` or `variants` in wrote a real edit, and the first cut of this rule
// dropped it silently (2026-12-22 re-review). `providerID` is always the host's,
// and `headers` is deliberately not in the list: the plugin does write it,
// empty, and a person who filled it in wrote a real edit.
const HOST_OWNED = new Set(["providerID", "options", "variants"])
const isEmptyRowMap = (v) => v !== null && typeof v === "object" && !Array.isArray(v) && Object.keys(v).length === 0
const hostStamp = (key, value) => key === "providerID" || ((key === "options" || key === "variants") && isEmptyRowMap(value))
// stripHostStamps takes the host's own marks off a row this plugin has no base
// for (a model the embedded catalog does not know): the host stamped them
// there too, and a live record must not carry the host's blanks.
const stripHostStamps = (entry) => {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return entry
  const out = { ...entry }
  for (const k of HOST_OWNED) if (Object.hasOwn(out, k) && hostStamp(k, out[k])) delete out[k]
  return out
}

// diffAgainst is the user's actual edit to a config model: only the leaves
// that differ from what the plugin itself writes for that id. The host hands
// the config hook's full 23-model table back as `given.models`, so merging
// the whole entry onto a live record would let the embedded catalog's fields
// (a name, a limit, a wire protocol) beat the vendor's live answer. The
// config hook and README keep what the person changed, not what the plugin
// wrote (2026-12-20 review).
//
// How far that table reaches was measured against the host on 2026-12-22, after
// a review read it as a persisted one: magpie rebuilds its provider copy from
// its own config file at the start of every loadPlugins pass (host.js's
// `config = { provider: {}, ...structuredClone(userConfig) }` and
// `ownConfig = new Map()` beside it), and the file holds no model table for this
// provider — `~/.config/magpie/providers.json` carries codar's `models` as the
// list of picked ids, which the config hook reads as "nothing given". So a
// regenerated catalog reaches an existing install on the next load: the table
// round-trips inside one process, where the embedded catalog cannot have moved.
// What did survive that round trip was the host's own stamps (HOST_OWNED above)
// and the address the plugin wrote (dropOwnAddress below, and the same rule
// inside apiBase).
const diffAgainst = (value, base) => {
  if (sameValue(value, base)) return undefined
  if (value && base && typeof value === "object" && typeof base === "object" && !Array.isArray(value) && !Array.isArray(base)) {
    const out = {}
    for (const [k, v] of Object.entries(value)) {
      if (MAGIC_KEYS.has(k) || (HOST_OWNED.has(k) && hostStamp(k, v))) continue
      const d = Object.hasOwn(base, k) ? diffAgainst(v, base[k]) : v
      if (d !== undefined) out[k] = d
    }
    return Object.keys(out).length ? out : undefined
  }
  return value
}
// dropOwnAddress takes the address this plugin wrote (lib/internal.mjs's
// addressIsOurs, the one rule both hooks and apiBase read) off a row, so what
// is merged back is the person's own fields only. The key is removed rather
// than set to undefined: mergeModel copies an undefined straight over ours
// (2026-12-22 review).
//
// Only `url` goes: `api.npm` and `api.id` are fields a person can edit too, and
// the first cut of this took the whole object with them (2026-12-22 re-review).
// An `api` that was nothing but the address is dropped entirely, which is what
// the host's next merge reads as "no api on this row".
const dropOwnAddress = (entry) => {
  if (!addressIsOurs(entry)) return entry
  const { url, ...restApi } = entry.api
  const { api, ...rest } = entry
  return Object.keys(restApi).length ? { ...rest, api: restApi } : rest
}

const CATALOG_TTL_MS = 5 * 60 * 1000
// ...and at most this many credentials' lists at once. The map is keyed by the
// credential, so a long-lived process that renews its token every so often
// would otherwise keep one entry per generation for as long as it runs
// (2026-11-29 review). Oldest out first: the list a person is looking at was
// written last.
const MAX_HELD_CATALOGS = 16

// catalogGen counts the resets. A read that started before one is an answer
// about the fixture before it, and it must not fill the cache the reset just
// cleared (2026-12-22 review; catalogInFlight's delete is fenced the same way).
let catalogGen = 0
// catalogSeq numbers the reads started for one account, and catalogNewest
// remembers the last one: a read that began before another must not answer as
// the newer one, whether it lands as a list or as a refusal. Wall-clock times
// were the first fence and two reads can start in the same millisecond; a
// sequence cannot (2026-12-22 re-review). The map is bounded like the cache.
let catalogSeq = 0
const catalogNewest = new Map()
const MAX_TRACKED_READS = 64
const markCatalogRead = (who) => {
  const seq = ++catalogSeq
  catalogNewest.delete(who)
  catalogNewest.set(who, seq)
  if (catalogNewest.size > MAX_TRACKED_READS) {
    const oldest = catalogNewest.keys().next().value
    if (oldest !== undefined && oldest !== who) catalogNewest.delete(oldest)
  }
  return seq
}
const isNewestRead = (who, seq) => catalogNewest.get(who) === seq

// resetCatalogCache forgets the held lists. The suite's fixtures answer for
// one account with one catalog, and a held answer from the fixture before it
// is not this test's. It hangs off testables rather than being exported: the
// host runs every exported function as a hook.
const resetCatalogCache = () => {
  catalogCache.clear()
  catalogInFlight.clear()
  catalogGen += 1
  return true
}
testables.resetCatalogCache = resetCatalogCache
// The cache's own key order is the LRU rule. Exposed only to the suite: no
// hook reads it, and the host runs exported names as hooks (2026-12-05 review).
Object.defineProperty(testables, "catalogCacheKeys", { get: () => [...catalogCache.keys()] })
// The two maps that share an in-flight write are named to the suite the same
// way: their point is that a credential does not sit in module state, and a
// test cannot read that off behaviour alone (2026-12-22 review). `renewalKeys`
// is the map's own keys (the digest). `checkinDigests` is not: that map is
// keyed by the account name, and what the digest rule keeps is the entry's
// `token`, the address of the credential the write is about — reading it here
// as a map key would say "the username is the digest" (2026-12-22 re-review).
Object.defineProperty(testables, "renewalKeys", { get: () => [...renewing.keys()] })
Object.defineProperty(testables, "checkinDigests", { get: () => [...checkinInFlight.values()].map((e) => e.token) })

// claimFreeModelsOnce is claimFreeModel with that guard around it. The
// campaign is named by the vendor's own answer, so the record is asked about
// that activity once it is known; only the in-flight claim is keyed on the
// account, because two check-ins at once must not both write.
const claimFreeModelsOnce = (token, username, opts) => {
  const key = (id) => `${username}\u0000${id}`
  const inFlight = claimingCampaign.get(username)
  if (inFlight) return inFlight
  const run = (async () => {
    // The work is shared, so it cannot be bound to one caller's signal: the
    // first check-in to arrive aborted, the second (still live) would lose
    // the claim with it (2026-11-27 review). The vendor's own budget bounds
    // it instead.
    const got = await claimFreeModel(token, { ...opts, signal: undefined, claimed: (id) => claimedCampaigns.has(key(id)) })
    if (got?.activityId) claimedCampaigns.add(key(got.activityId))
    return got
  })().finally(() => claimingCampaign.delete(username))
  claimingCampaign.set(username, run)
  return run
}

// WECHAT_POLL_MS bounds one QR status poll. The vendor's endpoint is a long
// poll — measured 2026-11-11: a "pending" answer held the request about 15
// seconds before replying — so TIMEOUT_MS (8s) would turn every poll into a
// timeout. 35 seconds leaves the vendor's own wait room without letting a dead
// connection hold the page forever.
const WECHAT_POLL_MS = 35 * 1000

// rawHasOnlyRecords says every entry of the host's table is a record: a null
// or a string one is dropped by the normalizer, and the host's own objects
// check would not throw on it either, but handing such a table back would.
const rawHasOnlyRecords = (raw) => Object.values(raw).every((v) => v && typeof v === "object" && !Array.isArray(v))

// markFallback is a table the host may read as a fallback: the very object
// with the marker on it when it can take a property, else a copy carrying
// the same entries and the marker (a table frozen over the RPC still reads
// as the fallback by the marker alone).
const fallBack = Symbol.for("magpie.fellBack")
const markFallback = (table) => {
  const out = table && typeof table === "object" ? table : {}
  if (Object.isExtensible(out)) return Object.assign(out, { [fallBack]: true })
  return Object.assign({ ...out }, { [fallBack]: true })
}

// sameTable says the normalized table holds what the host gave, entry for
// entry: the same model objects, and ids that were already the keys.
const sameTable = (raw, normalized) => {
  const keys = Object.keys(normalized)
  if (keys.length !== Object.keys(raw).length) return false
  return keys.every((k) => normalized[k] === raw[k])
}

// normalizeModels is the model table a hook received, as a list this plugin
// may hand back: plain records only (a null or string entry would make the
// host's Promise.all throw and take every provider down), no id-named
// property (__proto__ and friends, see noMagicKeys), and every entry
// carrying the id its key names.
const normalizeModels = (raw) => {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {}
  return noMagicKeys(Object.fromEntries(
    Object.entries(raw)
      .filter(([, v]) => v && typeof v === "object" && !Array.isArray(v))
      // An entry that already carries its own id is kept as it is, not
      // spread: sameTable below asks whether the normalized table holds the
      // host's own records, and spreading every one of them made that answer
      // "no" for every table — the branch that hands the host its own object
      // back (the identity a failed fetch is read by) was dead.
      .map(([id, m]) => [id, typeof m.id === "string" && m.id.trim() ? m : { ...m, id }]),
  ))
}

// signalOf finds the host's cancellation in whichever argument it arrives in.
// magpie 0.1.4824 calls `usage(getAuth, provider, { signal })` and
// `checkin(getAuth, provider)` (the second argument is a serialized copy of the
// provider, not options), so the argument that carries a signal is searched for
// rather than assumed — and a host that passes one somewhere else keeps working.
const signalOf = (args) => {
  for (const a of args) {
    const signal = a && typeof a === "object" ? a.signal : undefined
    if (signal && typeof signal.addEventListener === "function") return signal
  }
  return undefined
}

export async function CodarPlugin(input) {
  // Read fresh on every call instead of capturing one at plugin build time:
  // tests swap the global one after this point. The host does not put fetch
  // on input — host.js's loadPlugins hands over client/project/directory/
  // worktree/experimental_workspace/serverUrl/$/magpie — so this reads
  // globalThis.fetch, and there is no second path.
  const fetchImpl = (...args) => globalThis.fetch(...args)

  // The loader's baseURL: the provider's address as it is written down, "/v1"
  // included (the config hook sets it, the loader's comment says why). Until
  // then it is the vendor's gateway; a provider served through config always
  // has a config hook run first.
  let loaderBase = `${API}/v1`

  // SUCCESS_WORD is built once, not per call: the check-in's word branch used
  // to compile it on every answer (2026-11-29 review). It carries no `g`: this
  // one only reads the first match's index, and a global regex remembers
  // lastIndex between calls, which made the same answer read differently the
  // second time.
  const SUCCESS_WORD = new RegExp("成功(?!率)|\\bsucce(?:ss(?:ful(?:ly)?)?|ed(?:ed|ing|s)?)\\b(?!\\s+(?:rate|ratio)\\b)", "i")

  const plugin = {
    auth: {
      provider: ID,

      // No maxConcurrency. A number declared here is magpie's queue per
      // account or key (host.js's declared, internal/provider/concurrency.go:
      // nothing stated is no limit at all). The vendor's one measured answer
      // (2026-10-27: a fourth request at once, 429 concurrent_limit_exceeded)
      // cannot tell whether the vendor counts per model or per account; an
      // account-wide 3 risked queueing idle models behind the busy one, and
      // most community plugins declare none (measured 2026-11-21: only zcode
      // among the installed set states a number). The vendor's 429 then
      // reaches magpie as the vendor's own refusal; a person who knows their
      // account can still set a queue in the provider's settings. The catalog
      // is not read for a number either, for the same reason.

      // Three sign-in methods: a token (the Codar desktop's own login on this
      // machine, or one pasted from anywhere), one 「科搭OAuth登录」 page carrying
      // the vendor's own two ways in — the phone-and-SMS sign-in and the WeChat
      // QR scan — as tabs, the same tabs the vendor's web app puts in its login
      // dialog (扫码登录 / 手机号登录, measured 2026-11-13), and the account's own
      // name and password. The page is one entry because the host shows one
      // button per method and has no way to group them; the person picks the
      // way in on the page. The password sits beside it rather than on it: it
      // is typed into magpie's own dialog, where no browser password manager
      // is asked to save a Codar password against a random 127.0.0.1 port. Its
      // own IP check is finished in Codar's app, not on that page.
      //
      // Each hands the host a token and, with it, the token's own exp
      // (signInResult): the host keeps the sign-in as an oauth one, whose
      // expiry it renews through auth.refresh below before the token runs
      // out. A token past its exp cannot be renewed — the vendor answers
      // /v1/token/refresh with 401 for it (measured 2026-11-11) — so the
      // renewal only ever happens ahead of the expiry, and a sign-in whose
      // exp has already passed asks to sign in again.
      methods: [
        {
          // One token entry point with two sources: the desktop app's own
          // login on this machine, or a token pasted from anywhere. The field
          // is optional, so signing in from the desktop needs nothing typed.
          // The method is not keyless: magpie calls a keyless one with no
          // prompts at all (host.js's apiKey passes `inputs ?? {}`), and the
          // optional field is exactly what a merged entry has to show. An
          // empty answer still reads only the app's own file — one path,
          // taken from CODAR_HOME or the home directory. It takes no path
          // from the caller: magpie's local sign-in API is reachable by
          // anything that can reach magpie, and reading an arbitrary JSON
          // file for its token is not a thing that API should be able to do.
          type: "api",
          label: "科搭令牌（留空读本机）",
          prompts: [
            {
              key: "token",
              type: "password",
              message: "科搭访问令牌（留空则读取本机科搭令牌）",
              // empty is a choice, not an omission: it asks for this
              // machine's own login state
              validate: () => null,
            },
          ],
          async authorize(inputs = {}) {
            const typed = typeof inputs.token === "string" ? inputs.token.trim() : ""
            if (!typed) {
              const got = appToken()
              if (got.error) return { type: "failed", error: got.error }
              return signInResult(got.token)
            }
            // A pasted token is read the way the app's own file is: visible
            // ASCII only, an account name inside, and not past its exp. One
            // that fails here would be saved and then fail on the card, where
            // the fix is the same sentence said earlier.
            if (!tokenOf({ type: "api", key: typed })) return { type: "failed", error: "令牌内容无法识别（含空格、换行或非 ASCII 字符），请重新粘贴" }
            if (!usernameOf(typed)) return { type: "failed", error: "令牌里没有账号名，请粘贴科搭OAuth登录后的完整令牌" }
            if (expired(typed)) return { type: "failed", error: "登录已过期，请重新登录" }
            return signInResult(typed)
          },
        },
        {
          // One page for the vendor's own two ways in (signinpage.mjs).
          //
          // SMS: the vendor refuses to send a code without a solved Aliyun
          // captcha (measured 2026-11-11), and that captcha is a person's
          // puzzle in a browser, so the page asks for the number, the captcha
          // and the code. QR: the vendor's POST /v1/wechat/login/qrcode
          // answers a scene and the image it drew, and the page polls
          // /v1/wechat/login/status until the phone confirms.
          //
          // The page is served on 127.0.0.1 behind a random path, every vendor
          // call is made here, and the page never sees the token. The listener
          // answers for ten minutes at most.
          //
          // A password sign-in the vendor's IP check stopped is finished in
          // Codar's own app, not here: the check needs a temp token from that
          // refusal, and the host does not tell a plugin which account slot
          // is asking, so a page could take it and be saved under another
          // account (2026-11-27 review).
          type: "oauth",
          label: "科搭OAuth登录",
          instructions: "在打开的页面里选择扫码登录或手机号登录，完成后回到 magpie",
          async authorize(_inputs, { signal } = {}) {
            if (signal?.aborted) return { type: "failed", error: "登录已取消" }
            // Both vendor calls of a side are wrapped here: a refusal that
            // quotes what was sent must not print it on the page. The SMS code
            // goes out as the password field, and the verification call's
            // only credential is the temp token; the card's own cutting (scrub)
            // is used, so a vendor echo of either is cut, and no other number.
            // Both take the page's own signal: a call the closed page started
            // is abandoned with it.
            // A 200 carrying a refusal is still a refusal: `success:false`,
            // or a business code that is not a success, in the body or under
            // data. Taken as "sent", the page started its countdown over a code
            // that was never sent, and the person had no way to try again in
            // the same minute (2026-11-27 review).
            // A landing claim is the sentence's head clause saying the code
            // went out (「验证码已发送…」/「发送成功」/「sent」): advice or expiry
            // qualifiers after the first comma, period or colon are not a
            // second answer (「验证码已发送，10分钟内有效，过期无效」 went out),
            // while a refusal's head (「验证码发送不成功」, 「已发送次数过多」) or a
            // negated English claim (「was not sent」) is not a claim. One
            // reader decides it, and both send roads and the refusal walk read
            // it (2026-12-23 review: the walk read the trailing qualifier as a
            // refusal while this same sentence read as a claim, so a send that
            // went out answered the page as a failure).
            // A clause that opens with a condition (「如发送失败请稍后重试」,
            // "If the send failed, try again") is advice for a case that may
            // happen, not a report that it did: beside a landing claim it is
            // neither a claim nor a refusal. A conditional sentence standing
            // alone is still the vendor's own sentence and its failure words
            // are still read: 「若手机号欠费，验证码发送失败」 is a refusal and
            // 「如手机号格式不正确，请核对后重试」 is a reason to show
            // (2026-12-24 review).
            const conditionalSaid = (x) => /^\s*(?:如|若|假如|倘若|万一|if\b)/i.test(String(x ?? ""))
            // Which refusals are about *this send*. The family's state words also cover a
            // validity qualifier (「10分钟内有效，过期无效」 is a 无效), and that is not the
            // vendor taking the send back (2026-12-25 review: the first cut of the tail
            // veto below painted 429 over a code that had gone out).
            // 耗尽/余额 sit in this list as the family's wording: a body carrying them is refused by the
            // failure-list road before the tail veto is ever asked, so deleting them turns no row red
            // (2026-12-31 sweep) — the rows for those bodies pin the answer, not the member.
            const SEND_SCOPED =
              /发送|短信|验证码|号码|手机号|频率|频繁|限流|风控|维护|繁忙|超时|不可用|拒绝|错误|异常|系统|服务|网关|通道|用完|冻结|封禁|拥堵|限频|不存在|未注册|无效|失效|耗尽|用尽|不足|超限|超标|突破|击穿|余额|金额|点数|send|sms|delivery|rate|too many|gateway|daily limit|maintenance|busy|unavailable|system error|invalid|not registered|frozen|blocked|quota|limit|throttl|cap|restrict/i
            // …and whatever the state tier calls this account's machinery, from the one list the
            // readers share: the words above were a second copy of it, so each word that joined
            // REFUSAL_STATE had to be added here by hand, and was not (2026-12-31 review). The
            // nouns `MACHINERY` already carries (上限, 额度, 阈值, 窗口, 冷却, 名单) were taken out of
            // this copy rather than kept in both. No row turns red when the shared call is unwired —
            // those bodies are refused by the page's whole-body road first — so the sharing is written
            // here as structural, not as pinned by a row (2026-12-31 sweep): the words that only the
            // veto can see, `cap` and `restrict`, do have rows.
            const inScope = (tail) => SEND_SCOPED.test(tail) || machineryNamed(tail)
            // …and not a clause about how long the code stays valid: 「验证码已发送，10分钟内
            // 有效，过期无效」 and 「旧的 code 无效」 state a shelf life, not a refusal to
            // send, and vetoing on them painted 429 over a code that went out
            // (2026-12-26 review: the family's own validity words, not new ones).
            const VALIDITY_NOTE =
              /(?:旧的|原来的|上(?:一次|次))|\d+\s*(?:分钟|秒|小时|天)[^。；;，,]{0,4}[有无]效|有效期|过期|过时|到期|逾期|超时(?:之?后|内)/
            const claimsSent = (x) => {
              // a period is an edge only when no digit stands on either side of it: 「限流阈值1.已触发」 is
              // one clause, and splitting it let the comma-joined tail lose the compound noun's
              // own verb (2026-12-28 re-review)
              const parts = String(x).split(/[，,。；;！!？?：:\n]|(?<![0-9])\.(?![0-9])/)
              const offsets = [0]
              {
                let at = 0
                for (const part of parts) {
                  at += part.length + 1
                  offsets.push(at)
                }
              }
              const head = parts[0].trim()
              if (!head || refusalSaid(head)) return false
              // 「sent with no errors」 is not a negation: NO_ERRORS is the
              // family's stripping of the phrase, and a bare `no` read it as
              // one (2026-12-22 re-review)
              const bare = head.replace(NO_ERRORS, "")
              if (/\b(?:not|never|no|without|unable|cannot)\b|n['’]t\b/i.test(bare)) return false
              if (/过多|次数|频繁|限流|上限|超限|无法|不能|风控|维护|失败|错误/.test(bare)) return false
              // A tail that says the send itself failed is a second, harder
              // answer than the advice or expiry qualifiers the head rule
              // ignores: 「验证码已发送，发送失败」 is not a claim that a code
              // went out (2026-12-24 re-review; it read as sent before). The
              // failure must be the send's own: 「如接收失败请稍后重试」 is
              // conditional delivery advice after a send that went out, not a
              // refusal (2026-12-24 re-review of the first narrowing), and a
              // conditional clause is advice, not a report of one.
              // A tail the family reads as a refusal vetoes the head's claim too:
              // 「验证码已发送，限流阈值已触发」 says the limit fired, and the check-in's readers
              // call that sentence a refusal — one reader, one answer. The asides the
              // state tier already ignores (「验证码已发送，未触发任何限流」, 「发送成功，错误率 0%」)
              // stay asides, and a conditional tail stays advice (2026-12-25 review).
              if (
                parts
                  .slice(1)
                  .some((part, i) => {
                    // the veto reads the tail *from this part onward*, not the part alone:
                    // 「验证码已发送，限流已解除，阈值已触发」 has the state word lifted in one
                    // clause and asserted in the next, which is the same sentence the check-in
                    // calls a refusal (2026-12-27 re-review: per-part vetoes answered 200)
                    // the tail keeps its own separators: rejoining with a comma turned a
                    // bracket broken across a newline into a clean denial the veto could not
                    // see (2026-12-28 re-review)
                    const onward = String(x).slice(offsets[1 + i] ?? 0)
                    if (conditionalSaid(part) || !refusalSaid(onward) || !inScope(onward)) return false
                    // a shelf-life note exempts only itself: 「今日次数已达上限（过期不补）」 is
                    // still a refusal, because the cap was spoken before the note — while
                    // 「10分钟内有效，过期无效」 is the note saying the same thing twice
                    // (2026-12-26 re-review: cutting the veto at the note's first match let a
                    // bracketed cap answer 200 with a countdown the vendor never earned)
                    // a note exempts the refusal it states and nothing beyond it: 「10分钟内
                    // 有效且号码已被冻结」 is a frozen number, 「今日次数已达上限（过期不补）」 is a
                    // refusal spoken before the note, and 「旧的 code 无效」 is another code
                    // (2026-12-27 re-review; splitting the part on 且/并 measured identical
                    // to the position test alone and came out)
                    // a note exempts the refusal it states and nothing joined to it: a second
                    // predicate after 且/并 is the send's own (「旧的 code 无效且号码已被冻结」 is a
                    // frozen number), while 「10分钟内有效且号码已被冻结」 already read that way
                    // (2026-12-27 re-review: the first cut of the note rule did not split, and
                    // the marker short-circuited every refusal after it)
                    // every refusal in the part is asked on its own: a marker note
                    // (旧的/原来的/上一次) covers the one refusal it introduces and no other,
                    // so a second predicate joined by 且 or by nothing is still a refusal
                    // (2026-12-27 re-review: splitting on the conjunction alone left
                    // 「旧的 code 无效 号码已被冻结」 answering 200 with a countdown)
                    const noteExempts = (bit) => {
                      const note = VALIDITY_NOTE.exec(bit)
                      let rest = bit
                      let off = 0
                      let first = true
                      for (let i = 0; i < 6; i++) {
                        const at = refusalAt(rest)
                        if (at < 0) return true
                        const where = off + at
                        const marks = first && /^(?:旧的|原来的|上(?:一次|次))/.test(note?.[0] ?? "")
                        if (!(note && where >= note.index && (marks || where < note.index + note[0].length + 4))) return false
                        first = false
                        rest = rest.slice(at + 1)
                        off += at + 1
                      }
                      return false
                    }
                    return !noteExempts(onward)
                  }) ||
                parts
                  .slice(1)
                  .some(
                    (part) =>
                      !conditionalSaid(part) &&
                      /发送(?:不成功|失败|错误)|未发送|(?:send|sending|delivery|sms)[^,.;!?。；！？]*\bfailed\b|\bfailed\s+to\s+send\b|\bnot\s+sent\b/i.test(part),
                  )
              )
                return false
              return /已发送|发送成功|成功发送|\bsent\b/i.test(bare) || SUCCESS_WORD.test(bare)
            }
            // A refusal sentence: the family's words, unless the sentence is a
            // landing claim whose qualifiers merely happen to carry one (or
            // conditional advice beside such a claim)
            const refusedSaid = (body) => {
              const sentences = sentencesWithin(body)
              const claimed = sentences.some((x) => x && claimsSent(x))
              return sentences.some((x) => x && refusalSaid(x) && !claimsSent(x) && !(claimed && conditionalSaid(x)))
            }
            // The reason a refused send gives the page: the policy first (the
            // restriction, then the gate), then the vendor's own non-claim
            // sentence, then the caller's fallback
            const sendReason = (body, fallback) => {
              const sentences = sentencesWithin(body)
              const claimed = sentences.some((x) => x && claimsSent(x))
              const told = [saidBy(unwrapped(body) ?? body), ...sentences].filter(
                (x) => x && !claimsSent(x) && !(claimed && conditionalSaid(x)),
              )
              if (restrictedWithin(body)) return ACCOUNT_RESTRICTED
              if (gateWithin(body)) return CLIENT_GATED
              return told[0] || fallback
            }
            const sentOk = (body) => {
              const said = unwrapped(body)
              const node = said && typeof said === "object" ? said : body
              if (saidNo(node?.success) || saidNo(body?.success)) return false
              // The shared refusal walk, not only the two code fields: a 200
              // whose refusal sits in detail.code / error.code, or a word code
              // under error, answered {"ok":true} here, so the page painted
              // 验证码已发送 and started its 60 s countdown over a code that
              // never went (2026-12-19 review, reproduced on the /send route).
              // This endpoint is the one whose success word is a stated 0 at
              // any depth, so it asks the walk to keep one (zeroOk); every
              // other endpoint refuses a stated 0 at every node (2026-12-20
              // review).
              //
              // `all` because the exempted word is the check-in's day statement:
              // this endpoint sends a code, and a body that says the day was
              // already claimed says nothing about a code going out. Left
              // exempt, {"code":200,"error":{"code":"already_claimed"}} answered
              // {"ok":true} (2026-12-19 review).
              if (refusalWithin(body, { all: true, zeroOk: true })) return false
              // The two policy refusals are read the way every other hook
              // reads them — the client gate and the account restriction are
              // refusals wherever their words sit. A send whose body kept
              // 「验证码已发送」 outside and the gate's sentence in
              // `detail.message` started the page's 60 s countdown over a code
              // the vendor refused to send at all (2026-12-22 review).
              if (gateWithin(body) || restrictedWithin(body)) return false
              // The vendor's sentence, read by the same readers the daily
              // check-in uses: this endpoint's success word is 0, so a code
              // alone cannot carry the answer — a body that states its own
              // failure while numbering it 0 (「发送过于频繁，请稍后再试」) is a
              // code that did not go out. The check-in read that sentence before
              // this round only because its gate refused every code but 200;
              // with one reader here, the words are read by it too
              // (2026-12-19 review).
              //
              // Two changes to that reading (2026-12-19 review). The refusal is
              // read at every node of the wrapper chain and in every field a
              // sentence can sit in: saidBy reads the first non-blank string
              // and one `data` level, so a refusal two levels down, or one in
              // data under a top-level success sentence, answered {"ok":true}.
              // And the refusal tier is the one that refuses here: retry advice
              // rides with a code that went out (「验证码已发送，如未收到请稍后
              // 重试」), while the refusal tier (失败, 频繁, 限流, ...) names a
              // code that did not go out. The check-in keeps both tiers — a
              // 「稍后再试」 there never settled a day.
              if (refusedSaid(body)) return false
              // A numeric refusal under error/detail is a refusal here as it is
              // to the check-in, a stated 0 included: zeroOk keeps only a
              // node's own 0, the success word, and a 0 under error.code is
              // not that (2026-12-20 review: the check-in refused
              // {code:200,error:{code:0}} while the send answered
              // {"ok":true}). A null or a false that codeOf folds to 0 is the
              // same rule as a stated 0 — a business code that is not 200 is a
              // refusal, the family's own reading.
              if (nestedRefusalCode(body)) return false
              // codeOf answers NaN for a field that is not there, and NaN ?? x
              // is NaN: a success wrapper with no inner code (`{code:200,
              // data:{}}`) was read as a refusal and the page released its
              // cooldown over a code the vendor had sent (2026-11-28 review).
              const inner = codeOf(node?.code)
              const outer = codeOf(body?.code)
              const code = Number.isNaN(inner) ? outer : inner
              // A code-less answer is not proof a code went out: {} and a
              // refusal the vendor numbered in no code at all (「手机号不存在」)
              // answered {"ok":true}, and the page started its 60 s countdown
              // over a code that never went. This endpoint's success word is
              // the code (0 or 200); the success flag is the other spelling
              // (2026-12-19 review).
              if (Number.isNaN(code)) return node?.success === true || body?.success === true
              return code === 0 || code === 200
            }
            const smsSide = (send, verify) => ({
              sendCode: (phone, captcha, signal) => send(phone, captcha, signal).then(
                (body) => {
                  if (sentOk(body)) return body
                  // The reason a refused send gives the page, read by the one
                  // shared reader: the policy first (the restriction, because
                  // its fix is support, then the gate), the vendor's own
                  // sentence next — the inner node first and then every field
                  // a sentence can sit in — and the plugin's line only when
                  // the answer said nothing else. A sentence that claims the
                  // send landed is never the reason it did not
                  // (2026-12-22 review, 2026-12-23 review).
                  const why = sendReason(body, "发送失败，请稍后重试")
                  const e = new Error(scrubLine(String(why), phone))
                  // the page's own 429 is what it shows for a refused send; a
                  // refusal here left the vendor's cooldown untouched, so the
                  // page keeps its button usable after the countdown below
                  e.reply = 429
                  throw e
                },
                // The refusal the vendor spoke with an HTTP status instead of a
                // body is the same refusal: it answers the page's 429 too, so
                // the person may ask again either way. A request that never got
                // an answer (status 0: a timeout, an abort, the proxy gone) is
                // not a refusal the vendor made and stays the page's ordinary
                // error (2026-12-19 review). The number is the plugin's own
                // protocol with its page, not the vendor's status echoed back.
                (e) => {
                  // The body can carry the refusal's words where the envelope's
                  // message carries the vendor's success word: an HTTP 403 with
                  // {message:"发送成功", detail:{message: gate sentence}} went
                  // to the page as 「发送成功」, and an HTTP 500 whose body said
                  // 「The verification code was sent」 handed that claim to the
                  // person as the reason nothing was sent. The same reader the
                  // 200 road uses decides the sentence here, policy first, and
                  // a body with no sentence of its own keeps the transport's
                  // words unless they are a landing claim
                  // (2026-12-22 re-review, 2026-12-23 review).
                  const body = e?.body ?? null
                  // the transport's words are the fallback unless they are
                  // themselves a landing claim: an HTTP 500 whose envelope said
                  // 「发送成功」 and nothing else is not a reason
                  const spoke = String(e?.message ?? "").trim()
                  const why = sendReason(
                    body ?? {},
                    spoke && !claimsSent(spoke) ? spoke : "发送失败，请稍后重试",
                  )
                  if (restrictedError(e) || (body && restrictedWithin(body))) {
                    e.message = ACCOUNT_RESTRICTED
                    e.code = "account_restricted"
                  } else if (gatedError(e) || (body && gateWithin(body))) {
                    e.message = CLIENT_GATED
                    e.code = "client_not_supported"
                  } else if (why) {
                    e.message = scrubLine(String(why), phone)
                  }
                  if (typeof e?.status === "number" && e.status >= 400) e.reply = 429
                  throw e
                },
              ),
              verifyCode: (phone, code, pageSignal) =>
                verify(phone, code, pageSignal).catch((e) => {
                  // The code is what the page knows and what a refusal may
                  // quote back; the card's own cutting runs on the whole
                  // sentence, once.
                  const said = scrubLine(whyOf(e), code)
                  throw new Error(cut(said, 400) || "登录失败")
                }),
            })
            const signIn = smsSide(
              (phone, captcha, signal) =>
                request(`${ACCOUNT}/v1/verification-code`, {
                  method: "POST",
                  body: { phone, name: "user", type: "login", ...captcha },
                  // No businessCodes gate here: this endpoint's own rule is
                  // "0 or 200 is a sent code" (sentOk below), and the gate
                  // refused every code but 200 before sentOk ever saw the
                  // body — so a top-level {code:0} answered the page a raw
                  // "code 0" while the same success one wrapper down
                  // ({code:200,data:{code:0}}) was accepted. sentOk reads
                  // every refusal itself (refusalWithin), so this endpoint has
                  // one reader, and it is the one the other shapes of the same
                  // answer already went through (2026-12-19 review).
                  signal,
                }),
              (phone, code, signal) => login(phone, code, { signal }),
            )
            // Neither side carries a credential until it answers one: the code
            // request and the QR one are anonymous, as the vendor's web client
            // makes them.
            const qr = {
                  // the vendor's own helper posts (web index-*.js: ft's default
                  // method is POST), and its route answers a GET with "Method
                  // Not Allowed"
                  // A 200 is not a scene: the vendor states a refusal in the
                  // body too (a root code that is not a success), and the page
                  // used to draw a QR from `scene`/`qr_url` that a refusal did
                  // not carry, then poll a scene that never existed
                  // (2026-11-27 review).
                  qrcode: async (signal) => {
                    try {
                      const body = await request(`${ACCOUNT}${WECHAT_QR_PATH}`, { method: "POST", businessCodes: true, signal })
                      const scene = wechatQrOf(body)
                      if (!scene?.scene) {
                        // A policy refusal wherever its words sit is not a
                        // malformed answer: the page gets the policy sentence
                        // rather than 二维码数据不完整 (2026-12-22 re-review).
                        const policy = policyRefusal(body)
                        if (policy) throw new Error(policy)
                        // The answer said yes and carried no code: that is not a
                        // refusal the vendor worded (a refusal is stopped by
                        // businessCodes above), and naming it as one would make
                        // the two paths read the same in an error the person
                        // sees (2026-11-28 review).
                        const why = saidBy(unwrapped(body) ?? body)
                        throw new Error(why ? `二维码数据不完整：${cut(scrubShapes(String(why), ""), 180)}` : "二维码数据不完整")
                      }
                      return scene
                    } catch (e) {
                      // request() throws a stated refusal before the policy
                      // reader above runs, and its message is the envelope's
                      // first sentence — 「生成成功」 beside a policy sentence
                      // in detail.message. The policy's sentence is the error
                      // (2026-12-22 re-review).
                      const policy = restrictedError(e) ? ACCOUNT_RESTRICTED : gatedError(e) ? CLIENT_GATED : ""
                      if (policy) throw new Error(policy)
                      throw e
                    }
                  },
                  // the vendor's status endpoint is a long poll: it holds the
                  // request until the code's state changes, and measured 15
                  // seconds before answering "pending". The plugin's usual
                  // 8-second bound would report every one of those as a
                  // timeout, so this one call is given room past the vendor's
                  // own wait. An answer the vendor states with an HTTP status
                  // instead of a business code (404/410 for a scene that is
                  // gone) is the same expiry, not a page that stopped working.
                  status: async (scene, signal) => {
                    try {
                      return wechatStatusOf(await request(`${ACCOUNT}${WECHAT_STATUS_PATH}`, { method: "POST", body: { scene }, timeoutMs: WECHAT_POLL_MS, signal }))
                    } catch (e) {
                      if (e?.status === 404 || e?.status === 410) return { state: "expired", message: "" }
                      throw e
                    }
                  },
            }
            let page
            try {
              // Loaded here, not at module load: the catalog generator's
              // fixture copies the modules it needs into a temp directory,
              // and a top-level import of this one would make that fixture
              // fail to load. Only this method needs a page at all.
              const { startSignIn } = await import("./lib/signinpage.mjs")
              page = await startSignIn({
                ...signIn,
                ...qr,
                // What this page already knows is cut out of a vendor sentence
                // before it is shown: a refusal that quotes the number sent or
                // the code typed back is not a refusal the page may show in
                // full, and the temp token a handover carries is not for the
                // page either.
                clean: (said, body) => {
                  const known = [body?.phone, body?.code]
                  let out = String(said ?? "")
                  for (const v of known) if (typeof v === "string" && v) out = scrubLine(out, v)
                  return cut(out, 400)
                },
              })
            } catch (e) {
              // the one sign-in failure built without a scrubber: today only a
              // listen errno lands here, but a future throw carrying a path or
              // a vendor sentence would go straight to the card
              return { type: "failed", error: `无法打开登录页：${scrubLine(whyOf(e))}` }
            }
            // A sign-in cancelled while the page was being set up must not
            // leave a listener running for its whole TTL: addEventListener on
            // an already-aborted signal never fires, so the check is here.
            if (signal?.aborted) {
              page.close()
              return { type: "failed", error: "登录已取消" }
            }
            const onAbort = () => page.close()
            signal?.addEventListener?.("abort", onAbort, { once: true })
            // a signal that aborted between the check above and this
            // registration never fires: AbortSignal does not call a listener
            // added after its abort, and the page would sit for the whole TTL
            if (signal?.aborted) onAbort()
            // the callback's own signal (see callback below) closes the page
            // the same way the authorize's does
            const closeOnAbort = () => page.close()
            return {
              url: page.url,
              instructions: "在打开的页面里扫码或使用手机号登录，完成后回到 magpie",
              async callback(_result, { signal: callSignal } = {}) {
                // The host passes the callback its own signal, and a page left
                // open when the host gives up is a listener and a vendor poll
                // that keep running (2026-11-27 review). Either signal ends
                // the page: the callback's own, and the authorize's, which a
                // cancelled sign-in aborts.
                const own = callSignal ?? signal
                if (own?.aborted) page.close()
                else {
                  own?.addEventListener?.("abort", closeOnAbort, { once: true })
                  if (own?.aborted) closeOnAbort()
                }
                try {
                  const got = await page.wait(own)
                  // a state the vendor will not finish arrives as the page's
                  // own answer, not as a cancellation, and not after the
                  // listener's whole TTL
                  if (got?.error) return { type: "failed", error: got.error }
                  if (!got) return { type: "failed", error: "登录已取消" }
                  return signInResult(got.token)
                } finally {
                  signal?.removeEventListener?.("abort", onAbort)
                  own?.removeEventListener?.("abort", closeOnAbort)
                  page.close()
                }
              },
            }
          },
        },
        {
          // The account's own name and password, as the desktop client's
          // sign-in sends them (POST /v1/login on api.kuaipaper.com, read
          // off the web app's bundle). The password goes to the vendor in
          // that one request and is kept nowhere: what reaches the host is
          // the token. The result carries `refresh`, so the host takes the
          // oauth branch of its save() — which keeps access/refresh/expires
          // and not the answers these prompts collected — and it asks no key
          // of its own beside them (host.js's keyAsked). A vendor that
          // answers code 201 or ip_verify_required wants an SMS check this
          // plugin cannot pass for the user, so the answer names the way
          // that works instead of asking for a code that would then be sent
          // from a different machine. It comes after the sign-in page because
          // the host draws the methods in that order and the password is typed
          // into the host's own dialog; the IP check itself is finished in
          // Codar's app, not on this page.
          type: "api",
          label: "科搭账号密码登录",
          prompts: [
            {
              key: "username",
              type: "text",
              message: "科搭账号（手机号或账号名）",
              validate: (v) => (String(v ?? "").trim() ? null : "请填写科搭账号"),
            },
            { key: "password", type: "password", message: "科搭密码", validate: (v) => (String(v ?? "") ? null : "请填写科搭密码") },
          ],
          async authorize(inputs = {}, { signal } = {}) {
            const username = String(inputs.username ?? "").trim()
            const password = String(inputs.password ?? "")
            if (!username || !password) return { type: "failed", error: "请填写科搭账号和密码" }
            // The host gives this method its own signal (0.1.4824 and
            // 0.1.4940 both do). The login POST used to run without it: the
            // host's cancellation is wired to the global fetch, and the
            // native proxy is a socket, so a cancelled sign-in kept the
            // request until its own timeout (2026-11-28 review).
            if (signal?.aborted) return { type: "failed", error: "登录已取消" }
            try {
              const got = await login(username, password, { signal })
              if (signal?.aborted) return { type: "failed", error: "登录已取消" }
              return signInResult(got.token)
            } catch (e) {
              // The card shows this line: neither the account nor the password
              // goes into it, whatever the vendor quoted back. An IP-check
              // refusal points the person at Codar's own app (signInFailure):
              // the temp token it carries is not kept anywhere, because the
              // host does not say which account slot is asking and a handover
              // could be spent by another account's page.
              // A sentence that spells either of them, however it spells it,
              // is replaced rather than shown: the literal scrub catches the
              // vendor quoting them, and an encoded spelling (&#115;…, %73…)
              // is caught before that, because a refusal that went through
              // something rewriting text would otherwise hand the password to
              // the card and to whatever the host keeps (2026-12-02 review).
              const why = signInFailure(e)
              if (hidesSecret(why, username) || hidesSecret(why, password)) {
                return { type: "failed", error: "登录失败：请检查账号和密码后重试" }
              }
              return { type: "failed", error: scrubLine(scrubLine(why, username), password) }
            }
          },
        },
      ],

      // refresh renews a sign-in the host kept as oauth (signInResult) before
      // its exp: POST /v1/token/refresh with the current token as a bearer
      // answers the next one. It gives back the fields to keep over the old;
      // a sign-in the vendor will no longer renew throws with signIn
      // "expired", so the host marks the account rather than retry it.
      async refresh(auth) {
        const token = tokenOf(auth)
        // One renewal per token at a time. The host calls this hook from
        // whatever request found the token due, and two of those can arrive
        // together — a chat request and the card's own usage read. If the
        // vendor retires a token as it renews it, the second call would then
        // present one that is already dead, read 401, and the host would mark
        // the account signed out while the first call's token sat in its hand
        // (2026-12-02 review). Sharing the answer costs nothing when the
        // vendor does not rotate, and is the difference between a renewal and
        // a forced re-login when it does.
        if (!token) {
          const e = new Error("没有可续期的登录信息")
          e.signIn = "expired"
          throw e
        }
        const shared = renewing.get(tokenKey(token))
        if (shared) return shared
        const run = (async () => {
          if (expired(token)) {
            // Renewal is ahead of the expiry, never after it: the vendor refuses
            // an expired token (code 401), and asking would only log a failure.
            const e = new Error("登录已过期，请重新登录")
            e.signIn = "expired"
            throw e
          }
          const early = earlyRenewals.get(tokenKey(token))
          if (early && Date.now() - early < EARLY_RENEWAL_MS) return renewResult(token)
          let next
          try {
            next = await refreshToken(token)
          } catch (e) {
            // Measured 2026-12-07 with the real credential: /v1/token/refresh
            // answers 400 "Token is not close to expiration" for a token that
            // has not neared its exp. Nothing failed and nothing rotated, so
            // the same token is the true answer — an error here would show a
            // refusal for a renewal that did not need to happen, and would
            // read as a broken sign-in. The wording is the only signal the
            // vendor gives (status 400, no business code); if it ever changes,
            // this falls back to the error path below, which is what happens
            // today.
            // a policy refusal inside a body whose own words say the renewal
            // is early is the policy's, not a hand-back (2026-12-22 re-review)
            if (!restrictedError(e) && !gatedError(e) && /not close to expiration/i.test(String(e?.message ?? ""))) {
              rememberEarly(token)
              return renewResult(token)
            }
            earlyRenewals.delete(tokenKey(token))
            // The host keeps a failed renewal's sentence in memory and shows or
            // logs it (host.js's unrenewed, renewed:false), and the request it
            // came from carried the token: cut it here as every card line is
            // cut, so nothing that echoes it back is ever stored.
            //
            // A new error, not the one caught: an ApiError carries the vendor's
            // parsed answer on an enumerable `body`, and a vendor that echoes
            // the token into a refusal field would put the credential where the
            // sentence's cutting cannot reach. What leaves here is a cut
            // sentence and the two fields the host reads.
            // A policy refusal is the card's sentence, not the envelope's
            // success word a 403 gateway kept beside it: refreshToken maps the
            // 200 road, and this road maps the thrown one (2026-12-22
            // re-review).
            const policy = restrictedError(e) ? ACCOUNT_RESTRICTED : gatedError(e) ? CLIENT_GATED : ""
            const said = policy || scrub(typeof e?.message === "string" ? e.message : "", token) || "续期失败"
            const out = new Error(said)
            if (typeof e?.status === "number") out.status = e.status
            if (typeof e?.code === "string" || typeof e?.code === "number") out.code = e.code
            if (typeof e?.signIn === "string" && e.signIn) out.signIn = e.signIn
            throw out
          }
          earlyRenewals.delete(tokenKey(token))
          return renewResult(next)
        })().finally(() => renewing.delete(tokenKey(token)))
        // Registered before it is awaited, so a caller that arrives while the
        // first request is still open finds it rather than starting a second.
        renewing.set(tokenKey(token), run)
        return run
      },

      // No refreshLead: the host renews at its own lead (five minutes,
      // host.js's leadOf) when the plugin names none. Twelve hours was a
      // schedule nothing here measured, and a vendor renewal that did not
      // carry the token's exp forward would then have renewed on every
      // request for those twelve hours.
      //
      // No rotating either: the host reads it as "the vendor spends a
      // refresh token once", and this vendor has no separate refresh token —
      // /v1/token/refresh takes the same bearer token a request carries.
      // Whether a renewed sign-in refuses the old token has not been
      // measured; if it does, the flag is the one to add.

      // What a request for this account carries: the stored key. magpie falls
      // back to it without a loader, but the contract for a provider served
      // through config is `{ provider, loader, methods }` — the loader is the
      // one place a request's credential is read, and without it the host's
      // other entry points (OpenCode's own) have no key to send. An account
      // with no usable key answers {} rather than a made-up one. tokenOf
      // reads both shapes: the key a pasted sign-in keeps, and the access
      // token a sign-in signInResult handed over (which the host keeps as
      // oauth, so it does not fall back to `key` by itself).
      async loader(getAuth) {
        // A reader that throws (a damaged plugin-auth.json, a host answering
        // nothing) is "no key to send", not an exception out of the host's
        // request path: checkin and usage already read it that way.
        let got
        try {
          got = await getAuth()
        } catch {
          return {}
        }
        const token = tokenOf(got)
        if (!token) return {}
        // A token past its own exp is not a credential a request can use, and
        // every other entry (usage, checkin, models, refresh) refuses one.
        // The loader handed it over, so the chat request failed upstream
        // instead of the host asking the person to sign in again
        // (2026-11-28 review).
        if (expired(token)) return {}
        // `loaderBase` is "" only before this hook has ever run, so the arm below
        // is a real branch only for a host that loads before it configures (it has
        // happened: a second `CodarPlugin()` whose loader was reached first).
        return { apiKey: token, ...(loaderBase ? { baseURL: loaderBase } : {}), fetch: chatTransport }
      },

      // Check-in: POST /v1/daily-sign. The server distinguishes "claimed"
      // from "already claimed today" by business code — both are HTTP 200,
      // so read body's code. The return carries no signIn: the host only
      // passes outcome/credit/streak/message/until to magpie (host.js's
      // checkinOf), and flagging an expired account is usage's job (usage's
      // signIn is what gets read).
      async checkin(...args) {
        // The host keeps 300 code points of a check-in message (host.js's
        // checkinOf slices r.message). Every road out of this hook comes
        // through here, so the bound is applied once, whatever cut the
        // message was built with (2026-12-21 review).
        const fitsHost = (answer) => {
          if (!answer || typeof answer !== "object" || typeof answer.message !== "string") return answer
          return { ...answer, message: cut(answer.message, 300) }
        }
        // One write per account at a time, across every surface in this
        // process. `POST /v1/daily-sign` is not idempotent and the host asks
        // from more than one place (the card and the scheduler, or two windows
        // of it); without this, two callers each posted, the vendor granted
        // each, and both cards reported the whole delta as their own credit —
        // two claims shown for one day (2026-11-29 review). The second caller
        // waits for the first's answer and is told the same thing. Memory
        // only: another process has its own map, and the vendor's rolling
        // window is what settles that case.
        const getAuth = args[0]
        const signal = signalOf(args.slice(1))
        if (signal?.aborted) return fitsHost({ outcome: "failed", message: "签到已取消" })
        let auth
        try {
          auth = await getAuth()
        } catch (e) {
          return fitsHost({ outcome: "failed", message: scrub(whyOf(e), auth?.key) || "签到失败" })
        }
        const held = tokenOf(auth)
        const owner = held && !expired(held) ? usernameOf(held) : ""
        // No account name or an expired token: the body answers with its own
        // sentence rather than this wrapper inventing one.
        if (!owner) return fitsHost(await plugin.auth.checkinBody(args, auth))
        // One write, but not one caller's write. The entry carries how many
        // callers are waiting and a controller of its own: a cancel is the
        // caller's, so the POST stops only when the last waiter has left. A
        // lone caller's cancel still cancels (the test below says so), and a
        // caller leaving a pair no longer aborts the write the other one is
        // waiting for (2026-12-02 review).
        const join = (entry) => {
          entry.waiters++
          let left = false
          const leave = () => {
            if (left) return
            left = true
            entry.waiters--
            if (entry.waiters <= 0 && !entry.ctl.signal.aborted) {
              entry.ctl.abort(Object.assign(new Error("codar: the check-in was cancelled"), { name: "AbortError" }))
            }
          }
          if (signal?.aborted) leave()
          else signal?.addEventListener?.("abort", leave, { once: true })
          return () => {
            left = true
            signal?.removeEventListener?.("abort", leave)
          }
        }
        // A caller that arrives after the last waiter walked out does not join
        // that write: the entry's own controller is already aborted, so joining
        // would hand it a cancellation it never asked for and the day would
        // never be written by anyone (2026-12-20 review). It starts its own
        // entry below, and the old entry's cleanup only removes the map entry
        // when it is still its own.
        const held0 = checkinInFlight.get(owner)
        if (held0 && !held0.ctl.signal.aborted) {
          // A cancel that arrived before this caller ever registered is still
          // its own answer. Joining here made the late caller wait on a write
          // it had given up on and hand back that write's 签到成功, while the
          // body's own opening line and join() both treat a cancel as the
          // caller's (reproduced under load, where the first caller's awaits
          // did not finish before the second one registered) (2026-12-22
          // review). Only a caller that passed a signal has this road at all —
          // one that did not wait by choice (2026-12-22 re-review).
          if (signal?.aborted) return fitsHost({ outcome: "failed", message: "签到已取消" })
          const detach = join(held0)
          let answer
          try {
            answer = await held0.promise
          } finally {
            detach()
          }
          // The entry's answer is about the credential the entry carried. The
          // host can renew the token while that write is open, and then this
          // caller holds a different one: returning "登录已过期" to it tells a
          // person to sign in again on a token that was never sent, and the
          // vendor may well have retired the old one (the renewal question
          // AGENTS.md still lists as unmeasured). So the join still means one
          // write at a time — the caller waited for it — but an expiry answer
          // about someone else's credential is not this caller's answer: it
          // runs its own write below (2026-12-13 review).
          const aboutThisToken = held0.token === tokenKey(held)
          const expiry = answer?.outcome === "failed" && /登录已过期|登录已失效/.test(String(answer?.message ?? ""))
          if (aboutThisToken || !expiry) return fitsHost(answer)
        }
        // The body parses a few hundred lines of the vendor's answer, and a
        // shape it did not expect used to throw out of this hook: the host
        // logs it and the person sees nothing at all, not even "签到失败"
        // (2026-11-29 review). Everything the body does is inside this one
        // await, so one catch makes a throw an answer.
        // the digest, not the credential: this entry lives in module state
        // while the write is open, and the map's rule is the one earlyRenewals
        // states (2026-12-21 review), applied here 2026-12-22
        const entry = { waiters: 0, ctl: new AbortController(), promise: null, token: tokenKey(held) }
        // The body reads its cancellation from whichever argument carries it,
        // so the shared run is handed this entry's controller instead of the
        // first caller's signal: the callers' own cancellations are counted
        // by `join` and stop the write only when the last one has left.
        let placed = false
        const shared = args.map((a) => {
          if (a && typeof a === "object" && "signal" in a) {
            placed = true
            return { ...a, signal: entry.ctl.signal }
          }
          return a
        })
        if (!placed) shared.push({ signal: entry.ctl.signal })
        const run = plugin.auth.checkinBody(shared, auth).catch((e) => ({
          outcome: "failed",
          // tokenOf, not `key`: a saved sign-in is usually type:"oauth", where
          // the token is `access`. Defence in depth only — the path that
          // reaches this catch needs a token with an account name, which means
          // a JWT, which the shape rules cut with or without the key
          // (2026-12-05 test review, measured).
          message: scrub(whyOf(e), tokenOf(auth) || auth?.key) || "签到失败",
        }))
        entry.promise = run
        checkinInFlight.set(owner, entry)
        const detach = join(entry)
        try {
          return fitsHost(await run)
        } finally {
          detach()
          if (checkinInFlight.get(owner) === entry) checkinInFlight.delete(owner)
        }
      },

      async checkinBody(args, auth) {
        const signal = signalOf(args.slice(1))
        if (signal?.aborted) return { outcome: "failed", message: "签到已取消" }
        let token
        try {
          token = tokenOf(auth)
        } catch (e) {
          return { outcome: "failed", message: scrub(whyOf(e), auth?.key) || "签到失败" }
        }
        if (!token)
          return {
            outcome: "failed",
            message: unusableKey(auth) ? "令牌内容无法识别（含空格、换行或非 ASCII 字符），请重新登录" : "没有登录信息，请先登录",
          }
        const username = usernameOf(token)
        if (!username) return { outcome: "failed", message: "令牌里没有账号名，请粘贴科搭OAuth登录后的完整令牌" }
        if (expired(token)) return { outcome: "failed", message: "登录已过期，请重新登录" }

        const deadline = Date.now() + CHECKIN_BUDGET_MS
        const left = () => Math.max(1000, deadline - Date.now())
        const sopts = () => ({ fetchImpl, timeoutMs: Math.min(TIMEOUT_MS, left()), ...(signal ? { signal } : {}) })

        // How a claimed day answers: done, plus until. until is the contract
        // since magpie 0.1.1795 ("a plugin's until is when its answer stops
        // holding"): when the check-in answer stops holding, and when to ask
        // again. Codar uses a rolling 24 hours, and retry_after is exactly
        // that moment; once reported, magpie does not re-ask every 30 minutes
        // before noon. When the vendor gives no seconds (or gives 0), use a
        // 30-minute shelf life: that is only "how long we trust this answer",
        // not a made-up claimable moment on the vendor's behalf. Seconds must
        // first be statable, then trusted: numbers a rolling window cannot
        // produce (1e9 seconds is 31 years) and numbers the calendar cannot
        // write both fall back to the shelf life — taking them at face value
        // would settle this day into 2058 (see checkinWaitSecs and safeTime).
        // HTTP 400 can say the same thing (see the catch below), so this sits
        // here, one copy for each path.
        // Positive and negative signals in the wording, shared by both paths.
        // Failure words must override success words: vendor failure text says
        // 成功 inside a negation (不成功, 未成功) — the same characters that spell
        // an affirmation; a few words between a negator and success ("not been
        // successful", "did not succeed", "no success yet") count too — when
        // one sentence has both a success word and a failure word, read it as
        // failure; the cost is one more ask at the deadline, while reading it
        // as claimed settles the day at 0 points. A negator can also follow
        // the success word ("签到成功？否"), and that pair reads as failure. The
        // English pre-negation runs inside one sentence and stops at a comma
        // ("No errors, check-in successful" is a success); the Chinese
        // negations sit immediately before the success word, as a Chinese
        // comma joins one sentence's clauses, and a negation in one language
        // vetoes a success word in the other ("check-in not <success>").
        // Error words are the exception, because the vendor's success note
        // often carries one ("签到成功，无异常"), and so do the English
        // "no errors" / "without errors" / "with no errors". They are removed
        // before the word list is read, so the failure word inside a denial
        // does not veto the claim. Only error-shaped nouns: "no points were
        // added" is a different statement and must stay readable.
        // The shared walk reads the fields a sentence can sit in — message, msg,
        // error, detail — at each node of the wrapper chain; it does not read an
        // arbitrary field, and it does not read arrays (2026-12-25 review: a
        // sentence in `detail: [...]` or in a `reason` field is not seen by any
        // reader, which is one answer from all of them rather than two).
        // The failure wording is read by one shared reader (failureSaid in
        // lib/internal.mjs), so the daily check-in and the SMS send read the
        // same sentence the same way; the local names keep the call sites
        // below as they were.
        const failedWords = failureSaid


        // Success words are the vendor's own landing verbs: the Chinese 成功
        // beside a sign-in or claim verb ("签到成功", "领取成功"; 到账/发放 name
        // points landed), or succeed/succeeded/successful/success (but not
        // "success rate"/"success ratio"). Bare "available" is not one of
        // them, so "service unavailable" beside a 200 is read as the outage it
        // is — the failure words carry it, and a success word there would have
        // settled the day.
        // Every word rule reads at most this much of the vendor's sentence:
        // the rules are regexes, the project's rule is that regexes see the
        // first 8 KiB, and saidBy's answer can be an 8 MB body. The opening
        // words of a message are where a vendor states its outcome.
        // The prefix contract, same as the cleaners' (MAX_SCRUB_CHARS in
        // lib/internal.mjs records why): a regex over a megabyte field is a
        // stack overflow. A day statement buried PAST this window reads as a
        // plain answer rather than the day's own — no measured vendor wording
        // puts it that deep, and a card shows 120 characters anyway; the
        // bound is the price of the stall fix.
        const head = (words) => String(words ?? "").slice(0, MAX_SCRUB_CHARS)
        const successWord = (words) => SUCCESS_WORD.test(head(words))
        // negatedAt says the word at index at is negated: a Chinese negator
        // just before it, or an English one in the same sentence ("has not
        // clicked in successfully"; "already signed today? no, not yet").

        // next says the negation may also be the opening of what follows.
        // That is the shape a day's statement takes as a question —
        // "Already signed today? No, not yet", 「签到成功？否」 — and it reads the
        // rest of the body rather than a fixed window, so the answer does not
        // depend on how far into the message the word sits (2026-12-27 re-review).
        // Which negation counts is the reader's business: successDeniedIn takes a
        // negator *inside* the sentence through the failure list, so "Check-in
        // successful. No points were added" stays a claim, while a denial written
        // *after* the word answers it whoever spoke beside it ("稍后再试：签到成功？否").
        // "Not yet credited" (signed, points pending) and the vendor's words
        // (no other problem) are not denials of the state either way.


        // The sentences the answer carries, root first and the deepest wrapper
        // last: the day's word code is read at every node (alreadyWordNode),
        // and the day's wording has to be read the same way — dayStatement
        // read the envelope and the deepest node only, so a wording at a
        // middle node of a three-wrapper chain belonged to neither and the same
        // body read `claimed` over HTTP 200 and `failed` over 400/500 while
        // its word-code spelling settled the day everywhere (2026-12-20
        // review). Every field of every node is read, not the first non-blank
        // string of each: a denial or a day's wording in a second field was
        // invisible to the readers that used saidBy (2026-12-20 review).
        // dayWords is the sentence the day's checks read when the answer
        // carries more than one: the deepest sentence that names the day wins
        // over the envelope's own words (an outer generic "success" beside an
        // inner "Already signed today" was read off the outer one, and the
        // day's statement — and its wait — never reached the checks); with no
        // sentence naming the day, the outermost words stand.
        const dayWords = (r) => {
          let day = ""
          let first = ""
          for (const s of sentencesWithin(r)) {
            if (!first) first = s
            if (claimedWord(s)) day = s
          }
          return day || first
        }
        // how long until the next attempt.
        const claimedWord = (words) => {
          // the same card-sized prefix the failure scan reads: DAY_CLAIMED
          // is alternation-heavy, and a vendor message of megabytes would cost
          // a second per exec inside the host's shared hook
          // firstClaimAt, not the bare first match: a cap the sentence negates in front
          // of a stated day must not hide that day (2026-12-27 re-review). A rule stated
          // in the negative is still the rule — 「不能重复领取」 is a cap, not a denial of
          // the day — while the day's own claim negated is the denial (claimDenied asks
          // negatedDayClaim for that, and the two must not read the 不 of a rule as one)
          return Boolean(statedClaim(head(words))) && !failedWords(words)
        }
        // The day's statement when the answer names both: whichever comes
        // first speaks for the day — "Already signed successfully today" is
        // the window's statement with the outcome appended (already claimed),
        // while the vendor's words is this attempt's claim with the
        // rule appended (claimed, and the credit is real).
        const statedClaim = (flat) => {
          const a = firstClaimAt(flat)
          if (a) return a
          const r = ALREADY_CLAIMED.exec(flat)
          return r && CLAIM_RULE.test(r[0]) ? r : null
        }
        const alreadyFirst = (words) => {
          const flat = head(words)
          const a = statedClaim(flat)
          if (!a) return false
          const s = SUCCESS_WORD.exec(flat)
          return !s || a.index < s.index
        }
        // successSaidIn is the vendor saying this attempt landed: a success
        // word, no failure word, and not negated. Shared by the 2xx and the
        // HTTP-error branches — the second used to read the 400-beside-a-wait
        // pair over this attempt's own claim, and a day that just landed
        // said `done` with no credit.
        // The negation may also open the next sentence: "Already signed
        // successfully today? No, not yet" is a denial of this attempt, the
        // same way "Already signed today? No, not yet" is of the day.
        const successSaidIn = (words) => {
          if (!successWord(words) || failedWords(words)) return false
          const at = SUCCESS_WORD.exec(head(words))?.index ?? -1
          return !negatedAt(words, at, true)
        }
        // deepRefusal is a refusal nested in the answer's data: {code:200,
        // message:"签到成功", data:{code:200, data:{code:500, …}}} or
        // {code:200, data:{data:{success:false}}}. A gateway wraps the
        // vendor's refusal and the outer layer repeats the success wording;
        // read off the outer words and code alone, the day settled at 0
        // points. It walks the same `data` wrappers refusalWithin and
        // unwrapped read — the root itself is judged by the envelope checks
        // before this walk — and stops at the deepest node unwrapped() would
        // hand back.
        const deepRefusal = (body) => {
          let deep = body && typeof body === "object" && !Array.isArray(body) ? body : null
          for (let i = 0; i < 8 && deep; i++) {
            const inner = deep.data && typeof deep.data === "object" && !Array.isArray(deep.data) ? deep.data : null
            if (!inner) return null
            const innerCode = codeOf(inner.code)
            // `already_claimed` is the day's own statement, not a refusal:
            // read as one, a wrapped "Already signed today" was a failure
            // where the day was settled. The wording path judges it.
            const wordCode = errorCodeOf(inner)
            if (saidNo(inner.success) || refusedCode(innerCode) || (wordCode && !isDayWord(wordCode))) return inner
            deep = inner
          }
          return null
        }
        // The refusal inside says what the outer layer could not: an expired
        // sign-in or an account restriction is the fix the user needs.
        // deepAlready is the day's own statement at that depth, read the way
        // the flat path reads it: a 400 (or 200, or no code) beside the
        // rolling-window sentence is "already claimed", not a failure — the
        // deep walk returned the object before its words were read.
        const deepAlready = (inner) => {
          const deepWords = saidBy(inner)
          const deepCode = codeOf(inner?.code)
          const deepWord = errorCodeOf(inner)
          return claimedWord(deepWords) && alreadyFirst(deepWords) && !claimDenied(deepWords, Boolean(dayClaimNode(inner))) && !saidNo(inner?.success) && (deepCode === 400 || deepCode === 200 || Number.isNaN(deepCode)) && (!deepWord || isDayWord(deepWord))
        }
        // the wait a deep answer states, read where the daily-sign body carries
        // it (the inner object, or the wrapper's own retry_after)
        const deepSecs = (inner, fallbackSecs) => checkinWaitSecs(inner?.retry_after) || checkinWaitSecs(unwrapped(inner)?.retry_after) || fallbackSecs
        const deepAnswer = (inner, fallback) => {
          const innerCode = codeOf(inner?.code)
          // One order, the refusal readers' order: a restriction is about
          // the account and is not fixed by signing in again, so it speaks
          // before a 401/403 beside it, and a client gate is a policy the
          // sign-in page cannot fix either, so it speaks before the expiry
          // sentence too (refusalOf's rules, 2026-12-21 review).
          if (restrictedWord(errorCodeOf(inner)) || restrictedWithin(inner)) return { outcome: "failed", message: ACCOUNT_RESTRICTED }
          if (gateWithin(inner)) return { outcome: "failed", message: CLIENT_GATED }
          if (innerCode === 401 || innerCode === 403 || expiredWord(errorCodeOf(inner) ?? "")) return { outcome: "failed", message: "登录已过期，请重新登录" }
          // the refusal's own words, not the outer layer's success sentence —
          // and when the deep node has none, a fallback that itself reads as
          // this attempt's success is no fallback: a failure line that says
          // "签到成功" tells the user the day landed
          // The deep node's own sentence gets the same veto the fallback below
          // already had: `{code:200, message:"签到成功", data:{code:500,
          // message:"签到成功"}}` drew 「签到成功」 over an outcome of failed
          // (2026-12-12 review), which is the flat path's 2026-11-27 defect one
          // wrapper down.
          const saidInnerRaw = typeof inner?.message === "string" ? scrub(inner.message, token) : ""
          const saidInner = saidInnerRaw && !successSaidIn(saidInnerRaw) ? saidInnerRaw : ""
          const sane = typeof fallback === "string" && !successSaidIn(fallback) ? fallback : ""
          return { outcome: "failed", message: saidInner || sane || "签到失败" }
        }
        // A success word the sentence then denies ("…successful? No, not
        // yet") is no claim: the bare code:200 beside it used to settle the
        // day anyway, and the 2xx branch read it as a claim.
        // The shared word, the shared bound and the shared first match:
        // a copy without the rate lookahead matched "成功" inside "成功率"
        // and let that earlier match's negation veto this sentence's own
        // success (2026-12-21 review).
        const successDenied = (words) =>
          successWord(words) && !failedWords(words) && successDeniedIn({ message: String(words) }, SUCCESS_WORD)

        // claimDenied is the day's statement said and then denied: the
        // "already claimed" wording appears, but a negation turns it into
        // "not claimed" ("You have not already claimed today", "Already
        // signed today? No, not yet"). Every road to a settled day has to
        // respect it — the wording (claimedWord), the 400-beside-a-wait pair
        // on both the 2xx and the HTTP-error path, and a bare code:200 —
        // because the pair alone settles a day the vendor said was not
        // claimed, and the card then reports a claim that never happened.
        const claimDenied = (words, codeClaimed = false) => {
          // The day stated as open is the day not claimed: a plain 「今天还没有
          // 签到」 beside code:200 settled the day through this gate's absence
          // (2026-12-24 review). Every road that settles a day on a body's words
          // asks this one function — the 2xx wording road, the day's word-code
          // road, the 400-beside-a-wait pair on both roads, the bare code:200 road
          // and the success-flag road — and `deniedAnywhere` asks it per sentence.
          //
          // The day's own claim outranks a denial elsewhere in the same body: with
          // 「今天已签到，昨天还没签到」 the earlier gate read the second clause and
          // turned a landed day into a failure the host retries every 30 minutes
          // (2026-12-24 re-review; measured both orders beside a 400 with a wait).
          // What pins that order: the `both` / `bothEnglish` lines in test/plugin.test.mjs's
          // "a 200 that says the day is still open is not a claim" and the card row for
          // 「今天已签到，今天还没有领取」. Reverting either half — this return, or
          // dayOpenSaid's claim guard — leaves every other row green and flips exactly
          // those (2026-12-25 review: measured by reverting each half on its own).
          //
          // One scan with the row's, one answer of its own (2026-12-27 re-review): an
          // unnegated claim anywhere in the body means the day is not denied; a body whose
          // every claim match is negated states the denial in that same clause
          // (「Already signed today? No, not yet」); only when no claim word appears at all
          // does the open-day list speak. Taking the bare first match let a negated cap
          // ahead of 「今日已领」 answer the day open while the card drew 今天已领.
          // and a *bare* cap does not settle over the day's own clause: 「今日未签到，每日仅可
          // 领取一次」 states the day open, so the hook answers open like the card's row
          // instead of reporting a claimed day (2026-12-27 re-review)
          const head2 = head(words)
          if (dayClaimMatch(head2)) return false
          // a claim word the sentence itself negates is the denial written with the claim
          // as its subject (「You have not already claimed today」) — it outranks the word
          // code the way the unnegated claim does
          if (negatedDayClaim(head2)) return true
          // A claim the answer states by *code* outranks a denial in words, exactly as it
          // does on the card (the 2026-11-26 rule, re-pinned 2026-12-25)
          if (codeClaimed) return false
          // the day stated open outranks a bare cap: 「今日未签到，每日仅可领取一次」 is an
          // open day, not a claimed one (2026-12-27 re-review)
          if (NOT_CLAIMED.test(head2)) return true
          // A claim the answer states by *code* ranks the same way its wording
          // does: `{code:200, data:{code:"already_claimed", message:"今天还没有领取"}}`
          // settled 「今天已领」 on the card and `failed` here, and magpie re-asked a day
          // the vendor had closed (2026-12-25 review).
          // the cap settled nothing above and the day is not stated open: this is
          // the body that says neither, and the code's word carries it
          if (codeClaimed) return false
          return false
        }
        // deniedAnywhere is a denial in any sentence the answer carries, not
        // only the one the day's checks chose: with the day's sentence picked
        // from the whole chain, a denial sitting in another node used to be
        // read by the chosen-words checks alone and the day settled over it
        // (2026-12-20 review).
        const deniedAnywhere = (r, codeClaimed = false) => {
          // a day the body states as claimed is claimed, whatever another node says: the
          // per-sentence walk let 「{message:"今天还没有签到", data:{message:"今日已领"}}」 veto
          // its own claim, while the same pair in one clause is settled by the order inside
          // claimDenied (2026-12-27 re-review — the split was the readers, not the rule)
          const sentences = sentencesWithin(r)
          if (sentences.some((s) => dayClaimMatch(head(s)))) return false
          return sentences.some((s) => claimDenied(s, codeClaimed) || successDenied(s))
        }
        // waitIn says how long a refusal lasts, without saying it twice: request()
        // already wrote the header's Retry-After into the message it threw, and the
        // body's own retry_after would otherwise be appended beside it.
        // The host keeps 300 code points of a check-in message (host.js's
        // checkinOf slices r.message), not the 400 the card's scrub bound
        // would allow. A tail appended after a 400-point cut was dropped by
        // the host, so its room is reserved inside 300 (2026-12-20 review).
        const capped = (said, tail) => cut(said, Math.max(0, 300 - [...tail].length)) + tail
        const waitIn = (said, secs) => capped(said, said.includes("后可重试") ? "" : `（约 ${humanSecs(secs)}后可重试）`)


        // alreadyAnswer reports a settled day: done, with the moment to come
        // back (until). The wait is the answer's own seconds, capped by what
        // checkinWaitSecs accepts, and the 30-minute trust floor when it gave
        // none: a rolling 24-hour window never names no wait at all, so an
        // answer of "done" without a wait is a vendor that did not say one.
        const alreadyAnswer = (secs) => {
          const wait = secs ? humanSecs(secs) : ""
          const hold = safeTime(Date.now() + (secs || 30 * 60) * 1000)
          return withFreeModels({
            outcome: "done",
            message: `今天已领${wait ? `，${wait}后可再领` : ""}`,
            // hold is always non-zero; the condition is kept to be explicit:
            // "no until" is unacceptable on this path, and if it ever
            // happens it is omitted rather than reported as 0 and drawn as 1970.
            ...(hold ? { until: hold } : {}),
          })
        }

        // withFreeModels claims the vendor's one-time free-model campaign
        // beside the check-in. The check-in is the one moment this plugin acts
        // on the account on the user's behalf, and the campaign is the same
        // kind of act — its own page offers it as a button, and the claim
        // starts a usage window the user would otherwise have to remember to
        // open. It is best-effort: a campaign already claimed, none open, or
        // a refused call leaves the check-in's own answer exactly as it was,
        // because the check-in must never fail over an extra.
        //
        // A claim is a write, so it happens at most once per campaign per
        // process: the host can ask for the check-in twice at once, and a
        // campaign the vendor keeps reporting as available after a successful
        // claim would otherwise be posted again on every ask. The guard is
        // memory only — a new process simply asks the vendor again, which is
        // what its own answer is for.
        const withFreeModels = async (answer) => {
          let got = null
          try {
            got = await claimFreeModelsOnce(token, username, sopts())
          } catch {
            got = null
          }
          if (!got) return answer
          // The host keeps 300 code points of the check-in message, so the
          // suffix's room is reserved inside 300 — otherwise a long sentence
          // pushed the whole suffix past the host's cut (2026-12-20 review).
          const tail = "；已领取免费模型"
          return { ...answer, message: cut(String(answer.message ?? ""), Math.max(0, 300 - [...tail].length)) + tail }
        }

        // Points before claiming: the server's success answer carries no
        // points figure, and the credit this attempt lands is the difference
        // the balance read shows. The read happens before the claim so the
        // delta is this attempt's own; the card reports a number that can be
        // reported honestly. If unreadable, omit credit rather than report 0.
        let before = null
        try {
          before = await pointsOf(token, username, sopts())
        } catch {
          before = null
        }

        // claimAnswer is the check-in's "this attempt landed" answer, and every
        // road that says so says it the same way: the credit the two balance
        // reads show, the window the vendor stated, and the note that says the
        // number could not be read when it cannot. The 2xx road did that on its
        // own; the two error roads that settle the day as claimed skipped it,
        // so magpie printed the host's own "+0" for a claim the same body
        // reported with its real number one status code over
        // (2026-12-22 review).
        const claimAnswer = async (claimWord, secs) => {
          let credit = null
          try {
            const after = await pointsOf(token, username, sopts())
            const grew = (was, now) => (was == null || now == null ? null : Math.max(0, now - was))
            const general = grew(before?.general, after?.general)
            const agent = grew(before?.agent, after?.agent)
            // Both halves are finite non-negative JSON numbers; their sum can
            // still leave the double range (1e308 + 1e308 is Infinity), and a
            // credit the host cannot carry is JSON.stringify(Infinity) → null on
            // the wire. An unstatable sum is an unread credit, not 0.
            const sum = general != null && agent != null ? general + agent : null
            if (Number.isFinite(sum) && sum >= 0) credit = sum
          } catch {
            // If the difference is unreadable, don't report credit
          }
          // An omitted credit is not left silent beside the host's own "+0": the
          // message says the number could not be read, so the claim still reads
          // as a claim (magpie 0.1.4824 prints "%s check-in: %s +%g").
          const readIt = credit != null
          const word = claimWord || "签到成功"
          return withFreeModels({
            outcome: "claimed",
            ...(readIt ? { credit } : {}),
            ...(secs ? { until: safeTime(Date.now() + secs * 1000) } : {}),
            // The host keeps 300 code points of a check-in message
            // (host.js's checkinOf slices r.message), so the same bound applies
            // on every road that answers a claim (2026-12-21 review).
            message: readIt ? cut(word, 300) : cut(`${word}（点数变动未读到）`, 300),
          })
        }

        // An expiry anywhere in the chain outranks everything below: a 401
        // beside a cached "already signed today" (wording or word code) is a
        // dead sign-in, and the card that says 「今天已领」 hides the
        // re-login that fixes it. It is read before the deep wording and the
        // day's own word, not merely before this attempt's claim: the 400
        // wording path settles the day without a word code at all, so an
        // ordering that only guarded `already_claimed` still answered a 401
        // envelope with a cached sentence. The read is shared with the error
        // branch below, where a gateway's 400 can carry the same 401 in
        // `error.code` (2026-11-26 review). A body with no 401/403 or expiry
        // word is untouched, plain `{code:200, data:{code:"already_claimed"}}`
        // included.
        const expiryInChain = (root) => {
          for (let node = root, i = 0; i < 9 && node && typeof node === "object" && !Array.isArray(node); i++, node = node.data) {
            // every field the refusal walk reads, per node — a body whose
            // `code` is a word ("already_claimed") can still carry the death
            // in `error.code` or `detail.code`
            for (const c of [node?.code, node?.error?.code, node?.detail?.code]) {
              const num = codeOf(c)
              if (num === 401 || num === 403) return true
              const word = typeof c === "string" ? c.trim() : ""
              if (word && !Number.isFinite(Number(word)) && expiredWord(word)) return true
            }
            // And one wrapper deeper (error.detail.code): a dead sign-in is
            // dead wherever the gateway put the 401 (2026-12-20 review).
            for (const c of deepCodes(node)) {
              if (c.number === 401 || c.number === 403) return true
              if (c.word && expiredWord(c.word)) return true
            }
          }
          return false
        }
        // A cancelled check-in must not write: the day is spent even if the
        // answer never comes back, and the card would say failed over a claim
        // that landed (2026-11-27 review).
        if (signal?.aborted) return { outcome: "failed", message: "签到已取消" }
        let r
        try {
          r = await request(`${ACCOUNT}${SIGN_PATH}`, {
            method: "POST",
            body: { username },
            token,
            fetchImpl,
            timeoutMs: Math.min(TIMEOUT_MS, left()),
            ...(signal ? { signal } : {}),
          })
        } catch (e) {
          // The refusal's own words, cut, and never a sentence that reads as
          // this attempt's success: the same body arriving as a 4xx (a gateway
          // rewriting the status is this code's own documented reason to read
          // the body at all) drew 「签到成功（约 23 小时后可重试）」 over an
          // outcome of failed, while the 2xx branch's saneCard refused exactly
          // that line. Declared at the catch's own level, not inside the branch
          // that reads the body: the non-JSON path answers from here too, and a
          // block-scoped const left it a ReferenceError whose message became the
          // card (2026-12-12 review).
          // A refusal that states how long it lasts has to say the same thing
          // twice: in the sentence the person reads and in the `until` the host
          // schedules by. Both roads below wrote 「约 3 天后可重试」 with no `until`,
          // so magpie re-asked on its own half-hour cadence while the card
          // promised a wait the schedule never kept (2026-12-31 review). The
          // number is the clamped one: checkinWaitSecs refuses a wait past a day
          // and a bit, so a refusal cannot settle a day that reopens in 24 h.
          const waitHeld = (secs) => (secs ? { until: safeTime(Date.now() + secs * 1000) } : {})
          const failureLine = () => {
            const said = scrub(whyOf(e), token)
            return said && !successSaidIn(said) ? said : ""
          }
          // The host gave up, or this request's own clock ran out, while the
          // write may already have landed: the day is spent either way, so the
          // card says the result is unknown instead of "failed" over a claim
          // that counted (2026-11-27 review).
          // A timeout is the same situation as a cancel here: the POST was
          // sent and the answer never came, so the day may be spent. Only a
          // cancel that arrived before the send said "not written"; this
          // branch is past the send, and reading a timeout as "failed" told
          // the card the claim did not land while the vendor had it
          // (2026-11-29 review).
          if (e?.cancelled || whyOf(e) === "请求超时" || (signal?.aborted && whyOf(e) === "请求已取消")) {
            return { outcome: "failed", message: "签到请求已发出，结果未知，请稍后查看卡片" }
          }
          // Account restriction and an expired sign-in both answer 403, but
          // the fix is completely different: the former means contacting the
          // vendor, only the latter means signing in again. Recognize the
          // vendor's account_restricted first, then the re-login case; the
          // word in the body counts even beside the client gate's sentence, as
          // the balance reads have it (one question, asked by restrictedError;
          // 2026-12-22 re-review).
          if (restrictedError(e)) return { outcome: "failed", message: ACCOUNT_RESTRICTED }
          if (gatedError(e)) return { outcome: "failed", message: CLIENT_GATED }
          if (signedOut(e)) return { outcome: "failed", message: "登录已过期，请重新登录" }
          // HTTP 400 can also mean "already claimed today": request() throws
          // on non-2xx first, and without handling this step a 400 with an
          // English message ("Already signed today") is read as a failure with
          // no until, and the host asks again every 30 minutes. The decision
          // is the same as the 200 branch below: the wording is recognized,
          // or business code 400 pairs with a readable retry_after — but when
          // the words name a failure (a rate limit, maintenance) neither
          // counts; that is "retry later", and reading
          // it as already claimed reports a failure as success and pushes the
          // next ask past those seconds.
          // The already-claimed pair is not tied to one HTTP status: a gateway or
          // proxy rewrites the vendor's 400 into a 409/422/429/500/503 and keeps
          // the body, and the body's own business code and words still say the
          // day was claimed. Reading only HTTP 400 there reported a failure,
          // dropped the wait, and sent magpie back every 30 minutes over a day
          // that was settled.
          const body = e?.body && typeof e.body === "object" ? e.body : null
          if (body) {
            // Both waits are read: the body's data.retry_after is what the
            // business layer said, the header's Retry-After is what the gateway
            // said. Without the header one, a claimed day fell back to the
            // 30-minute trust floor.
            const deepBody = unwrapped(body)
            const secs = checkinWaitSecs(body.data?.retry_after) || checkinWaitSecs(deepBody?.retry_after) || checkinWaitSecs(body.retry_after) || checkinWaitSecs(e.retryAfter)
            const words = dayWords(body)
            // The vendor's failure sentence anywhere in the answer, read by
            // the shared walk: the day's statement won over a refusal sitting
            // in error.message or detail.message beside it, so the two
            // spellings of the day's statement (wording vs word code)
            // answered differently on the same body (2026-12-19 review).
            const failedAnywhere = failureSaidWithin(body)
            // The day's word code, as deep as the 2xx branch reads it, is also the
            // body's claim stated by code (see claimDenied).
            const alreadyWordNode = dayClaimNode(body)
            const codeClaim = Boolean(alreadyWordNode)
            const deniedSomewhere = deniedAnywhere(body, codeClaim)
            // The vendor's sentence can be the whole refusal: a rewritten
            // body that keeps a 200 beside it is still the client gate, and
            // read as an ordinary failure it hid the fix (an API key or
            // support, not a re-login).
            if (gateWithin(body)) return { outcome: "failed", message: CLIENT_GATED }
            if (expiryInChain(body)) return { outcome: "failed", message: "登录已过期，请重新登录" }
            const bc = codeOf(body.code)
            // The same success-first rule as the 2xx path below: an error body
            // whose success word comes first is this attempt's claim with the
            // rule appended, not the day already claimed — the pair
            // alone used to settle it as `done` over the vendor's own words,
            // dropping the credit. The success word (with the failure veto)
            // decides.
            // The explicit refusals come first, as they do on the 2xx path:
            // a success word beside success:false or a wrapped refusal is
            // how a rewritten answer looks, not a claim. An expiry or an
            // account restriction is the fix the user needs, whatever the
            // words say. A business code in words ({"code":"invalid_token"},
            // the vendor's own refusal spelling) is a refusal too: read as
            // "no code" it let a success word in the same body settle the day.
            const w = body.data && typeof body.data === "object" && !Array.isArray(body.data) ? body.data : null
            const wCode = codeOf(w?.code)
            const wWord = errorCodeOf(w)
            const wRefused = Boolean(w) && (saidNo(w.success) || refusedCode(wCode) || Boolean(wWord && !isDayWord(wWord)))
            const wordCode = errorCodeOf(body)
            const deniedFlat = saidNo(body.success) || wRefused || Boolean(wordCode && !isDayWord(wordCode))
            const successSaid = successSaidIn(words) && !failedAnywhere && !deniedSomewhere
            const deep = deepRefusal(body)
            // The day's statement at that depth is the day's statement only
            // when the answer names no failure and no denial anywhere: a
            // refusal in another node settled the day over a body that says
            // 失败 (2026-12-20 review).
            if (deep && deepAlready(deep) && !failedAnywhere && !deniedSomewhere) return alreadyAnswer(deepSecs(deep, secs))
            if (deep) return { ...deepAnswer(deep, secs ? waitIn(failureLine() || "签到失败", secs) : failureLine() || "签到失败"), ...waitHeld(secs) }
            // A numeric refusal under error/detail, at any wrapper depth, is a
            // refusal by the same rule the root code follows: the send refused
            // {code:200, message:"签到成功", error:{code:500}} while this
            // reader claimed the same body (2026-12-19 review).
            if (nestedRefusalCode(body)) return { outcome: "failed", message: secs ? waitIn(failureLine() || "签到失败", secs) : failureLine() || "签到失败", ...waitHeld(secs) }
            // On the error branch a success word is this attempt's claim only
            // when the body also states a business code that can carry one:
            // 200 (the business layer said yes, whatever the hop in front of it
            // answered) or 400 (the layer refused while the body said the claim
            // landed, with the window's rule appended). A bare success word
            // beside an HTTP error is not a claim — a gateway shell that
            // happens to contain it, or a server that repeated the word while
            // failing, would otherwise settle the day and stop magpie asking.
            const claimFirst = successSaid && !alreadyFirst(words) && (bc === 200 || bc === 400)
            // The day's own word code, as deep as the 2xx branch reads it:
            // {code:200, data:{code:"already_claimed", retry_after}} settled
            // the day over HTTP 200 and answered "HTTP 400" over 400/409/500,
            // because only the wording was read here. magpie then re-asked
            // every half hour on a day that was already claimed (2026-12-19
            // review, reproduced across the four statuses).
            if (restrictedWord(wordCode)) return { outcome: "failed", message: ACCOUNT_RESTRICTED }
            if (wordCode === "client_not_supported") return { outcome: "failed", message: CLIENT_GATED }
            if (bc === 401 || bc === 403 || expiredWord(wordCode)) return { outcome: "failed", message: "登录已过期，请重新登录" }
            // The 400-beside-a-wait pair: the vendor's "already claimed" in its
            // usual shape. A failure word still vetoes it (risk control and
            // rate limits answer 400 with seconds too), and so does a success
            // word that comes first (that is this attempt's claim, below).
            // success:false, a wrapped refusal and a code in words veto it too.
            // successDenied is successSaidIn's exact complement (same word,
            // same veto, same negation), so claimFirst already says the
            // sentence was not denied; the denial is read here only for the
            // branch below, which answers the paths that do not claim.
            const deniedSaid = successDenied(words)
            // What may veto the day's own word code: a refusal wrapped in
            // `data` (wRefused) or a root word code that is not
            // `already_claimed` — the same two vetoes the wording road below
            // applies, and not the flat `success:false` flag: that flag is
            // the vendor's "this attempt did not land" beside the day's
            // statement, and the wording road lets the day win over it (the
            // 2xx road has always read it that way too).
            const dayRefused = wRefused || Boolean(wordCode && !isDayWord(wordCode))
            const pair = bc === 400 && secs && !failedAnywhere && !claimFirst && !claimDenied(words, codeClaim) && !deniedSomewhere && !deniedFlat
            if (claimFirst && !claimDenied(words, codeClaim) && !deniedFlat) return await claimAnswer(scrub(words, token), secs)
            if (pair) return alreadyAnswer(secs)
            // Same gate as the wording above: a code that can carry the day's
            // statement, no explicit refusal in the chain, no success word
            // claiming this attempt first — and no failure word, no denial.
            // The wording roads veto on those two, and the word code must
            // not be a second road past them: a body that says the request
            // was too frequent and still carries the day's word code settled
            // the day over 400/429, so magpie stopped asking and the day's
            // claim was lost (2026-12-19 review).
            // The day's denial vetoes the day's word code as well: a body
            // that says the day is not claimed ("Check-in successful? No, not
            // yet" beside an already_claimed code) is the vendor contradicting
            // itself, and the wording road reads the contradiction as no
            // claim. The two spellings of the day's statement must not answer
            // differently (2026-12-19 review).
            if (alreadyWordNode && !claimFirst && !dayRefused && !failedAnywhere && !claimDenied(words, codeClaim) && !deniedSaid && !deniedSomewhere && (bc === 200 || bc === 400 || Number.isNaN(bc))) return alreadyAnswer(secs)
            if (deniedSaid) return { outcome: "failed", message: (secs ? waitIn(scrub(whyOf(e), token), secs) : scrub(whyOf(e), token)) || "签到失败", ...waitHeld(secs) }
            // The words that name the day ("24小时内仅可领取一次") are the day's
            // statement on the codes that can carry it: 200 (it already went
            // through), 400 (today's wording), or no code. A flat
            // success:false beside them is the same flag the 2xx branch lets
            // the day's words win over (the vendor's activity flag says "this
            // call", the sentence says "this day"); a refusal wrapped in
            // `data` or a code in words still vetoes, as it does there.
            // The day's wording settles the day only when it comes first, the
            // same order rule the 2xx path's wordsSaid keeps: a success word
            // ahead of the rule is this attempt's claim (which needs a code
            // that can carry it, above), not the day's statement — read as
            // one it settled the day as `done` over HTTP 400 while the same
            // body at HTTP 200 read `claimed` (2026-12-19 review).
            const claimStated = claimedWord(words) && !wRefused && !(wordCode && !isDayWord(wordCode)) && !failedAnywhere && !deniedSomewhere && alreadyFirst(words) && (bc === 400 || bc === 200 || Number.isNaN(bc))
            if (claimStated) return alreadyAnswer(secs)
            if (deniedFlat) {
              const said = failureLine() || "签到失败"
              return { outcome: "failed", message: secs ? waitIn(said, secs) : said, ...waitHeld(secs) }
            }
            // The body's own code 200 is the business layer saying the attempt
            // landed, whatever the hop in front of it answered — the 2xx road
            // reads the same body the same way, and a bare {code:200} read
            // `failed` here and `claimed` there (2026-12-20 review). A
            // code-less body is not trusted here: the word alone is a gateway
            // shell's text (the pinned {message:"签到成功"} at 400 is failed).
            if (bc === 200 && !claimDenied(words, codeClaim) && !successDenied(words) && !deniedSomewhere && !failedAnywhere) {
              return await claimAnswer(scrub(words, token), secs)
            }
            if (secs) return { outcome: "failed", message: waitIn(failureLine() || "签到失败", secs), ...waitHeld(secs) }
          }
          // An answer that is not JSON at all — a gateway's plain-text 429, an
          // HTML error page, an empty body — has no `data.retry_after` to read,
          // but `request` already put the header's seconds into the sentence it
          // threw and kept the number on the error. The last round gave every
          // refusal road the same `until` as its sentence, and missed exactly
          // this one: the card said 「（约 1 小时后可重试）」 and magpie re-asked in
          // half an hour (2026-12-31 re-review).
          const saidSecs = checkinWaitSecs(e?.retryAfter)
          return {
            outcome: "failed",
            message: failureLine() || "签到失败",
            ...(saidSecs ? { until: safeTime(Date.now() + saidSecs * 1000) } : {}),
          }
        }

        const code = codeOf(r?.code) // an object code must not throw (see pointsOf)
        // The success criterion matches the vendor client (app.asar's k0 only
        // calls ft): a numeric code other than 200 is a refusal, and a
        // response without a code counts as claimed — today's success
        // response carries code:200, but this vendor's activity endpoint
        // carries no code at all (only {data,message,success}), and someday
        // check-in may omit it too; recognizing only 200 would report a
        // claimed day as a failure.
        //
        // No models on the window: aside windows do not enter routing
        // (magpie's allowanceOf skips aside/text first), and the GUI has no
        // such field to draw; and once the host sees models on any window it
        // leaves the whole card out of quotas.json (quota_last.go's keepLast,
        // "a pool that can't be written down isn't kept"), so the account
        // loses its last reading across restarts. The model names are in the
        // window's name already.
        // claimed. It says "today", not "this attempt", so it may or may not
        // carry a code: 400 is today's spelling, but no code (the activity
        // endpoint's shape) says the same thing. The wording is read the way
        // the client reads it (saidBy, 8 spellings). This must be checked
        // first: it is a statement about "the day", and overrides any
        // per-attempt flag below (see the success:false section).
        //
        // Either test counts as the day already claimed: the wording is
        // recognized (Chinese and English, see DAY_CLAIMED), or the "400
        // plus a readable retry_after" pair — in a rolling 24-hour window,
        // a 400 that also gives seconds until the next claim is almost
        // certainly the day already claimed. When the wording is not
        // recognized (different language, different phrasing, or long noise
        // before the 400 line), the pair still works. The wording check
        // runs on un-truncated text: said is the card-safe 400-character
        // version, and if the vendor's statement is at the end, the full
        // sentence is lost.
        // The wrappers are read as deep as deepRefusal reads them: a body
        // that carries the day's sentence two `data` levels in said it just
        // the same, and reading only the outer envelope read it as a claim.
        const words = dayWords(r)
        const said = scrub(words, token)
        // The vendor's failure sentence anywhere in the answer, read by the
        // shared walk: the day's wording won over a refusal sitting in
        // error.message or detail.message beside it, so the two spellings of
        // the day's statement (wording vs word code) answered differently on
        // the same body (2026-12-19 review).
        const failedAnywhere = failureSaidWithin(r)
        const codeClaim = Boolean(dayClaimNode(r))
        const deniedSomewhere = deniedAnywhere(r, codeClaim)
        // The sentence alone can be the entire refusal (a rewritten body with
        // a 200 still beside it): the success word it must not override is a
        // claim, this is the vendor saying the credential is not for this
        // client at all. The restriction's own word outranks it, as in the
        // balance reads.
        if (restrictedWithin(r)) return { outcome: "failed", message: ACCOUNT_RESTRICTED }
        // The sentence is where a rewritten body keeps the word
        // (`{code:401, message:"account_restricted"}` is a refused account, and
        // reading the 401 first sent the user to a re-login that cannot fix it,
        // 2026-11-26 review). It is read by restrictedWithin above, which walks
        // every sentence field rather than the joined message alone, so the
        // second reader here went (2026-12-22 review).
        if (gateWithin(r)) return { outcome: "failed", message: CLIENT_GATED }
        // An expiry anywhere in the chain outranks everything below: a 401
        // beside a cached "already signed today" (wording or word code) is a
        // dead sign-in, and the card that says 「今天已领」 hides the
        // re-login that fixes it. It is read before the deep wording and the
        // day's own word, not merely before this attempt's claim: the 400
        // wording path settles the day without a word code at all, so an
        // ordering that only guarded `already_claimed` still answered a 401
        // envelope with a cached sentence (2026-11-26 review). A body with no
        // 401/403 or expiry word is untouched, plain
        // `{code:200, data:{code:"already_claimed"}}` included.
        if (expiryInChain(r)) return { outcome: "failed", message: "登录已过期，请重新登录" }
        // The vendor wraps a refusal in `data` on every other reader (points,
        // the status row, activities, the catalog): {code:200, data:{code:500}}
        // or {code:200, data:{success:false}} is HTTP yes, business no. The
        // check-in answer is flat today ({code, message, data}), but reading
        // only the envelope would settle such a refusal as a claim — the day
        // is recorded, credit is read off a balance that never grew, and the
        // host stops asking. A wrapped refusal is a refusal here too: an inner
        // 401/403 is an expired sign-in, any other non-200 code or a
        // success:false is a check-in failure. The inner wrapper is only read when it
        // is an object and not the answer's own data list (the sign-in may
        // carry data the plugin does not read, like today's retry_after).
        const wrapped = r?.data && typeof r.data === "object" && !Array.isArray(r.data) ? r.data : null
        const wrappedCode = codeOf(wrapped?.code)
        // `already_claimed` is the day's own statement, not a refusal (the
        // wording path below decides what it means); every other word code
        // under `data` is a refusal.
        const wrappedWord = errorCodeOf(wrapped)
        const wrappedRefused = wrapped && (saidNo(wrapped.success) || refusedCode(wrappedCode) || Boolean(wrappedWord && !isDayWord(wrappedWord)))
        // The card line: the vendor's words cut to leave the wait's room.
        const saidCard = (tail) => capped(said, tail)
        // A failed card must not read as a claim. The vendor answers some
        // refusals with 「签到成功」 (or a plain "Success") beside the code or a
        // false flag, and the failure line showed that sentence over an
        // outcome of failed (2026-11-27 review). The deep path already keeps
        // its own guard; this is the flat one's.
        const saneCard = (tail) => {
          const maybe = saidCard(tail)
          return maybe && !successSaidIn(maybe) ? maybe : ""
        }
        // Both waits: the body's data.retry_after is what the business layer
        // said, and a 2xx answer's Retry-After header is what the gateway said
        // (request() keeps it beside the body — see headerWaitOf). Without the
        // header one, a refusal the body spells without seconds lost the wait
        // the gateway stated.
        const earlySecs = checkinWaitSecs(r?.data?.retry_after) || checkinWaitSecs(unwrapped(r)?.retry_after) || checkinWaitSecs(r?.retry_after) || checkinWaitSecs(headerWaitOf(r))
        // If a failure answer still gives seconds until the next try
        // (business codes 429/503 often do), the card states them — the user
        // need not wait for magpie's next ask. The HTTP-layer Retry-After is
        // already in the message via request(); this fills in the half where
        // HTTP is 200 and the business code refuses in the body. A vendor that
        // already wrote a concrete wait into its own words ("please retry in
        // 10 minutes") gets no second copy: wroteWait sees that wording and
        // waitSaid stays empty, so the card keeps the vendor's own sentence
        // with its own wait, and never states the same wait twice.
        const wroteWait = /(?:retry|try)\s+(?:again|later)|[0-9]+\s*(?:分钟|小时|秒)后/i.test(words)
        const waitSaid = earlySecs ? (wroteWait ? "" : `（约 ${humanSecs(earlySecs)}后可重试）`) : ""
        // The number the card states is the number the schedule keeps. Every 2xx
        // refusal road below wrote 「（约 N 后可重试）」 and returned no `until`, so
        // magpie re-asked on its own cadence while the card named a wait: two
        // halves of one answer disagreeing, and the sentence the vendor stated
        // (2026-12-31 review). `earlySecs` is already capped by checkinWaitSecs,
        // so this cannot hold a rolling 24-hour day shut for a week — the other
        // half of the same review.
        const heldCard = (msg) => ({
          outcome: "failed",
          message: msg,
          ...(earlySecs ? { until: safeTime(Date.now() + earlySecs * 1000) } : {}),
        })
        const heldDeep = (said) => ({ ...deepAnswer(deep, said), ...(earlySecs ? { until: safeTime(Date.now() + earlySecs * 1000) } : {}) })
        // The "400 plus a readable retry_after" pair only counts on 400, and
        // only when the wording does not say failure: the vendor's risk
        // control and rate limits also answer 400 with seconds, and that is
        // "retry later", not "already claimed today". A 200 answer with no
        // code that carries seconds proves nothing (gateway shells and
        // announcements elsewhere can look like that). Recognized wording is
        // counted separately (see wordsSaid).
        // success:false is the vendor's explicit refusal; the 400-beside-a-wait
        // pair is weaker evidence and does not override it (words that name the
        // claim itself do — see wordsSaid).
        const refused = code === 400 && !failedAnywhere && !saidNo(r?.success) && !claimDenied(words, codeClaim) && !deniedSomewhere
        // The words say the day is claimed on the codes that can carry that
        // statement: 200 (it already went through), 400 (today's wording),
        // or no code at all. They do not on a 500/503 — that is a server
        // failure that happened to repeat the sentence, and reading it as
        // `done` would settle the day off an error. 401/403 keep meaning
        // "sign in again", never a claim. A 200 beside the words is the one
        // shape that used to fall through to "just claimed" with a credit of
        // 0 over a day that was already settled.
        // Same veto as the HTTP branch above: a sentence that also says the

        // statement, however clearly it names the window — reading it as
        // `done` settles a day that was never claimed.
// A sentence that says both the vendor's words and the window rule is this
        // attempt's claim with the rule appended; reading it as the day already
        // claimed threw away the credit and the vendor's own words. The success
        // word (with the failure veto) decides that, so it is read first.
        const successSaid = successSaidIn(words) && !failedAnywhere && !deniedSomewhere
        // The denial of the claim vetoes the day's wording as it does its
        // word code (successDenied; the HTTP-error branch returns on the same
        // check before reading the wording): a body whose own sentence denies
        // the claim is not a settled day, and the 2xx and error answers of the
        // same body must read alike (2026-12-19 review).
        const wordsSaid = claimedWord(words) && alreadyFirst(words) && !successDenied(words) && !failedAnywhere && !deniedSomewhere && (code === 400 || code === 200 || Number.isNaN(code))
        // The 400-beside-a-wait pair counts as "already claimed" only when the
        // words do not name this attempt's success: a vendor that answers
        // "Already signed today" beside this attempt's own "签到成功" is
        // telling two things at once, and the success word is this attempt's
        // claim and appending the rule, and reading the pair
        // over the words turned a real claim into `done`, dropped the credit,
        // and replaced the vendor's own sentence. The ordering check cannot see
        // it — a denial sentence does not match the 24-hour phrasing — so the
        // success word (with the failure veto, the same one the code gate
        // below exempts) has to veto the pair here too.
        const claimFirst = successSaid && !alreadyFirst(words)
        const already = wordsSaid || (refused && Boolean(earlySecs) && !claimFirst)
        // When the answer states the vendor's business code
        // account_restricted in the body, say this first: it is not tied to
        // an HTTP status — a gateway answers 403 today, and may one day put
        // this word beside 200. This is not expiry; re-login does not fix it
        // (the same decision as in the catch above).
        if (restrictedWord(errorCodeOf(r))) return { outcome: "failed", message: ACCOUNT_RESTRICTED }
        // …and when a gateway stripped the code but left the vendor's sentence
        // in a 2xx body, that sentence is still the restriction: read as a claim
        // the card says the day was claimed while chat is refused.
        if (restricted({ message: words })) return { outcome: "failed", message: ACCOUNT_RESTRICTED }
        // A business code in words is a refusal, as in the catch above: read
        // as "no code" it let the answer's success word settle the day.
        const wordCode = errorCodeOf(r)
        if (wordCode && !isDayWord(wordCode)) {
          if (expiredWord(wordCode) || code === 401 || code === 403) return { outcome: "failed", message: "登录已过期，请重新登录" }
          if (restrictedWord(wordCode)) return { outcome: "failed", message: ACCOUNT_RESTRICTED }
          if (wordCode === "client_not_supported") return { outcome: "failed", message: CLIENT_GATED }
          return heldCard(saneCard(waitSaid) || "签到失败")
        }
        // A refusal one wrapper deeper than `data` ({data:{data:{code:500,
        // success:false}}}): the envelope says 200 and the refusal is two
        // levels in; read as a claim it settled the day at 0 points.
        const deep = deepRefusal(r)
        // The day's statement at that depth is the day's statement only when
        // the answer names no failure and no denial anywhere: a refusal in
        // another node settled the day over a body that says 失败
        // (2026-12-20 review).
        if (deep && deepAlready(deep) && !failedAnywhere && !deniedSomewhere) return alreadyAnswer(deepSecs(deep, earlySecs))
        if (deep) return heldDeep(saidCard(waitSaid) || "签到失败")
        // A numeric refusal under error/detail, at any wrapper depth, is a
        // refusal by the same rule the root code follows: the send refused
        // {code:200, message:"签到成功", error:{code:500}} while this reader
        // claimed the same body (2026-12-19 review).
        if (nestedRefusalCode(r)) return heldCard(saneCard(waitSaid) || "签到失败")
        // The day's own word (`already_claimed` under data) is the day's
        // statement, as the wording is: it settles the day unless a success
        // word names this attempt first. Without this the bare code:200
        // below recorded a claim that never landed, with credit off a
        // balance that never grew.
        // the root and the eight `data` wrappers unwrapped() walks: the same nodes
        // refusalWithin reads, so the two cannot disagree on a body
        const alreadyWordNode = dayClaimNode(r)
        // (codeClaim above is this node's existence, read as the day's claim)
        // The same vetoes the wording road uses, and the same code gate: a
        // code that can carry the day's statement (200, 400, or none), no
        // failure word, no denial of the day, no refusal wrapped in `data`,
        // no success word claiming this attempt first. The refusal answer
        // above reads them the same way, so the two roads cannot settle a
        // day the vendor only said was busy — nor refuse it on 400 that they
        // settle on 200 (2026-12-19 review: the word-code road had neither
        // the gate nor the wrapped-refusal veto, so the same body answered
        // `done` over HTTP 200 and `failed` over 400/409/500).
        // The same denial veto the wording road has (successDenied, above):
        // a body whose words deny the claim does not settle the day by its
        // word code alone, so the two spellings of the day's statement answer
        // the same way (2026-12-19 review).
        if (alreadyWordNode && !claimFirst && !wrappedRefused && !failedAnywhere && !claimDenied(words, codeClaim) && !successDenied(words) && !deniedSomewhere && (code === 400 || code === 200 || Number.isNaN(code))) return alreadyAnswer(earlySecs)
        // 401/403 is an expired sign-in (or an account restriction), and what
        // the user sees is the fix, not a code — also read before
        // success:false: in `{code:401, success:false}` the success:false is
        // a flag the expiry answer carries along, and it must not override
        // the re-login sentence with the vendor's wording. Account restriction and
        // expiry both answer 403 but have different fixes (see the catch
        // above).
        if (code === 401 || code === 403) return { outcome: "failed", message: "登录已过期，请重新登录" }
        // A refusal wrapped in `data` (see wrappedRefused above): an inner
        // 401/403 is an expired sign-in, anything else a check-in failure. Read after
        // the envelope's own 401/403 so the fix the user sees is the envelope's,
        // and before success:false so a wrapped success:false is reported the
        // same way as the flat one.
        if (wrappedRefused) {
          if (wrappedCode === 401 || wrappedCode === 403) return { outcome: "failed", message: "登录已过期，请重新登录" }
          if (restrictedWord(errorCodeOf(wrapped))) return { outcome: "failed", message: ACCOUNT_RESTRICTED }
          if (gateWithin(wrapped)) return { outcome: "failed", message: CLIENT_GATED }
          return heldCard(saneCard(waitSaid) || (Number.isFinite(wrappedCode) ? `签到失败（code ${wrappedCode}）` : "签到失败"))
        }
        // One place does not follow the client: when the answer itself says
        // `success: false` (the flag the vendor uses on its activity
        // endpoint), it is a failure whether or not a code is present —
        // code:200 beside success:false is exactly "the HTTP layer says yes,
        // the business layer says no".
        //
        // The exception is the already-claimed answer: when its words name
        // the day and it also carries success:false, the day really was
        // claimed and this call really did not land — both are true. Reading
        // it as failed costs more on this side: magpie re-asks a failed day
        // every 30 minutes (workbuddy_checkin.go's wbCheckinRetry) while the
        // claimed answer is kept until the moment the vendor stated. No
        // balance read for credit on a refusal — credit is for a claim that
        // actually landed.
        if (saidNo(r?.success) && !already) return heldCard(saneCard(waitSaid) || (Number.isFinite(code) ? `签到失败（code ${code}）` : "签到失败"))

        // The code gate follows the vendor's client, which only treats a
        // non-200 number as failure. A 400 that spells this attempt's success
        // (a success word, then the window rule)
        // is this attempt's claim, not a refusal: the success word decides, as
        // the order rule above says. Other codes keep refusing — a 500 that
        // happens to carry a success word is still a server failure.
        if (refusedCode(code) && !already && !(code === 400 && successSaid)) return heldCard(saneCard(waitSaid) || `签到失败（code ${code}）`)
        if (already) return alreadyAnswer(earlySecs)
        // At this point, only two shapes can still be a real claim: code:200,
        // or a code-less answer with success:true (the vendor's activity
        // endpoint has this shape). The gap between them: a 200 answer that
        // carries neither code 200 nor success, with no "success" in the
        // wording either — that says nothing at all; a gateway shell or a
        // maintenance announcement can look like that. Reading it as claimed
        // settles the day at 0 points and the host stops asking; so a claim
        // must have a definite positive signal, and everything else is truthfully
        // reported as failure so the host asks again later.
        // Success words must override negations (see failedWords above): a
        // message with both a success word and a failure word in natural
        // language is read as failure.
        // A code-200 body is not exempt from the failure words an HTTP 400 body
// is: the client reads 200 as success, but the vendor's words beside
        // code 200 is still a refusal this attempt did not land, and reading it
        // as claimed settles the day at zero points. The code and the flag stop
        // being enough the moment the words say otherwise.
        // The success flag is a road to a settled day like code:200, so the
        // denial gates it too (see claimDenied): a success flag beside "You
        // have not already claimed today" used to settle the day as claimed.
        const positive = ((code === 200 || r?.success === true) && !claimDenied(words, codeClaim) && !successDenied(words) && !deniedSomewhere) && !failedAnywhere
        if (!(positive || successSaid))
          return heldCard(saneCard(waitSaid) || "签到失败（应答没有说明结果）")
        // The claim answer carries until too, when the vendor stated the next
        // window beside the success: the README promises "the answer reports
        // the claim ... and carries until", and without it magpie fell back to
        // its own 30-minute cadence until the next answer said otherwise.
        // The credit and the unread note are claimAnswer's, so the road answers
        // a claim the way every other road does (2026-12-22 review).
        return await claimAnswer(signMessage(r, token), earlySecs)
      },

      // Usage: point balance + today's check-in state + free model activities
      // (omit what can't be fetched).
      async usage(...args) {
        const getAuth = args[0]
        // The host can give up on a card (a closed panel, a timed-out refresh);
        // without the signal the four reads keep the process busy for their own
        // 8 s after nobody is waiting, and a proxy start behind them holds.
        const signal = signalOf(args.slice(1))
        if (signal?.aborted) return { error: "已取消", signIn: "" }
        let auth, token
        try {
          auth = await getAuth()
          token = tokenOf(auth)
        } catch (e) {
          // token is not read yet on this path (getAuth failed): the key the
          // auth callback did answer with, as the check-in's catch cuts by.
          const why = restrictedError(e) ? ACCOUNT_RESTRICTED : scrub(whyOf(e), token ?? auth?.key) || "用量查询失败"
          return { error: why, signIn: restrictedError(e) ? "" : signedOut(e) ? "expired" : "" }
        }
        if (!token)
          return { error: unusableKey(auth) ? "令牌内容无法识别（含空格、换行或非 ASCII 字符），请重新登录" : "没有登录信息，请先登录", signIn: "" }
        const username = usernameOf(token)
        if (!username) return { error: "令牌里没有账号名，请重新登录", signIn: "" }
        if (expired(token)) return { error: "登录已过期，请重新登录", signIn: "expired" }

        const deadline = Date.now() + USAGE_BUDGET_MS
        const left = () => Math.max(1000, deadline - Date.now())
        const opts = () => ({ fetchImpl, timeoutMs: Math.min(TIMEOUT_MS, left()), ...(signal ? { signal } : {}) })

        // Four reads are independent, fire them together (the vendor's own
        // client does the same: app.asar's S0 uses allSettled on
        // /v1/gettoken, /v1/agent/balance, /api/user/self): the card waits
        // for the slowest, not the sum of all four, and the worst case is
        // one TIMEOUT_MS — the plugin's usage budget does not cover the host's
        // time before the hook (see the time comment at file header), so the
        // slower the hook, the less left for it. Points being unreadable means
        // the whole card is wrong (balance is the primary item); the other two
        // are additional info and omitted when unreadable.
        const [pointsR, agentR, statusR, actsR] = await Promise.allSettled([
          pointsOf(token, username, opts()),
          agentPointsOf(token, username, opts()),
          request(`${ACCOUNT}${SIGN_STATUS_PATH}`, { method: "POST", body: { username }, token, ...opts() }),
          request(`${API}${ACTIVITIES_PATH}`, { method: "GET", token, ...opts() }),
        ])

        // pointsError is the reason "one card item could not be read". When
        // magpie's card sees error, it draws only that line and no windows
        // (assets/kernel.js's pqLine / quotaWindows), so it is not a "partly
        // read" marker: when part is read, draw the part that was read; only
        // when no points at all were read does the whole card become one
        // error line.
        let points
                // Set when one balance read said "signed out" and the other handed back a
        // number: the card keeps the account's state without an error line.
        let signedOutLive = false
        if (pointsR.status === "fulfilled") {
          points = pointsR.value
          // General points and Agent points are two reads: use what gettoken
          // gives, fall back to /v1/agent/balance only when it does not (the
          // i.agentPoints ?? cm value in S0). If the other read fails, treat
          // it as unspecified; it does not affect what gettoken answered.
          if (points.agent == null && agentR.status === "fulfilled") points.agent = agentR.value
          // a restriction on the second read is the account's answer even when
          // the first read worked; an expiry there is not (the token was just
          // accepted), so the agent figure is simply left unspecified. The
          // re-review read the remaining difference — a 401 on the general read
          // with a live agent figure marks `signIn: "expired"`, this order marks
          // nothing — as the two-readers shape again, and asked what happens when
          // the agent endpoint 401s because the *account* died. Both balance roads
          // send the same bearer to the same host (measured 2026-12-31: two
          // `request(ACCOUNT…)` calls with one token), so an endpoint saying
          // "token_invalid, please sign in again" beside a general read that just
          // answered 200 with a figure is a contradiction this plugin cannot resolve
          // by asking the person to sign in — a fresh sign-in produces the same
          // pair. The mark stays with the road whose own answer says the credential
          // died, which is the 2026-12-22 reading, kept and pinned for both body
          // spellings (a bare 401 and the named-token sentence).
          if (agentR.status === "rejected" && restrictedError(agentR.reason))
            return { error: ACCOUNT_RESTRICTED, signIn: "" }
          if (agentR.status === "rejected" && gatedError(agentR.reason))
            return { error: CLIENT_GATED, signIn: "" }
        } else {
          const e = pointsR.reason
          // A number the same bearer gave is the vendor saying this credential
          // still answers, so a 401 on the *other* read cannot be the whole
          // card's verdict: the figure is drawn and the sign-in mark is kept
          // without an error line, which is the shape the host hides nothing
          // behind. Both reads failing on a sign-out is still the error card
          // below (2026-12-31 review — the mirror case, a live first read beside
          // a sign-out second one, has been answered this way since 2026-12-22;
          // the two adjacent rows disagreed about one body).
          // A figure of 0 beside a 401 says nothing the 401 did not say (and 0 is
          // this file's spelling of "not stated" on several roads), so only a
          // positive number contradicts the sign-out verdict (2026-12-31 review,
          // from the row that pins `{data:{code:401,…}}` beside an agent read of 0).
          const liveAgent = agentR.status === "fulfilled" && Number(agentR.value) > 0
          // An expired sign-in is the whole card's answer: the other two reads
          // would say the same, retrying elsewhere does not help, and the only
          // thing the user can do is sign in again. Keep this the original
          // sentence; do not turn it into a code. Account restriction (403
          // account_restricted) is not expiry and re-login does not fix it;
          // say it the way the vendor does.
          if (restrictedError(e)) return { error: ACCOUNT_RESTRICTED, signIn: "" }
          if (gatedError(e)) return { error: CLIENT_GATED, signIn: "" }
          if (signedOut(e) && liveAgent) signedOutLive = true
          else if (signedOut(e)) return { error: "登录已过期，请重新登录", signIn: "expired" }
          // The general-points read failed: if the other balance endpoint
          // answered an Agent number, still draw the check-in row, activities
          // and Agent points — skip the wallet row, since general points are
          // unspecified this time; inventing a 0 would make routing rank a
          // funded account last. Only when both reads fail is the whole card
          // one error line.
          // the second balance read is the other half of the same account:
          // its restriction or expiry is the account's answer, not one row's.
          // Swallowed before, the card reported the first read's 500 while
          // the account was actually restricted or signed out.
          if (agentR.status === "rejected" && restrictedError(agentR.reason))
            return { error: ACCOUNT_RESTRICTED, signIn: "" }
          if (agentR.status === "rejected" && gatedError(agentR.reason))
            return { error: CLIENT_GATED, signIn: "" }
          if (agentR.status === "rejected" && signedOut(agentR.reason))
            return { error: "登录已过期，请重新登录", signIn: "expired" }
          const agent = agentR.status === "fulfilled" ? agentR.value : null
          if (agent == null) return { error: scrub(whyOf(e), token) || "点数查询失败", signIn: "" }
          points = { general: null, agent }
        }

        const windows = []

        // Today's check-in: claimable again at this time tomorrow. When the
        // wait is over (retry_after 0) this row must still be there — that is
        // exactly the "claimable now" moment, and the old secs > 0 form made
        // it disappear. No used: check-in is not a quota that gets used up;
        // magpie's plugin_usage.go marks an aside row without a share as Text

        // as a 100% progress bar.
        //
        // The state is read the way the vendor's app does (app.asar's um):
        // data can be that boolean, or an object naming it (four spellings);
        // both shapes draw this row, all other shapes draw nothing. Its code
        // gate comes first: the vendor also calls ft first when it calls the
        // status endpoint (a numeric code other than 200 counts as failure),
        // then um reads the answer. Recognizing data alone would draw a
        // signed row out of an answer the vendor counts as a failure, at a
        // moment the vendor itself would only say the query failed. This row
        // is supplementary: if it cannot be drawn, skip it and the card still
        // reports points.
        // An explicit success:false is no answer about the state, whatever
        // its data echoes: the row is supplementary, so it is skipped.
        const status = statusR.status === "fulfilled" ? statusR.value : null
        // The gates read the envelope and every wrapper the vendor put around
        // it: a refusal arrives in the same wrapper as a success
        // ({data:{code:500,…}}, {data:{success:false,…}}) and the state fields
        // sit beside it — read without the wrapped gates, a failed answer drew
        // a signed row. A {data:{data:{code:500, isSigned:true}}} passed a
        // first-level gate and was drawn as a signed day, so the walk goes as
        // deep as the check-in's.
        // refusalWithin, not a local walk: errorCodeOf reads `data.code`, so
        // the day's own `already_claimed` word under data read as a refusal
        // here and the check-in row vanished.
        // Every code the chain states, read the way the other readers read
        // it: a number other than 200 is refusal (the vendor's ft gate runs
        // before it reads the state, a stated 0 included), and a word naming
        // the sign-in's death or a restricted account is no state to draw a
        // day from. refusalWithin reads the numeric codes too, and this gate
        // also covers the word and deep spellings beside them; without it
        // `{code:0,data:{isSigned:true}}` drew 「今天已领」 from an answer the
        // same body's points read refuses, and `token_invalid` beside a claim
        // word drew it over a dead sign-in (2026-12-19 review).
        const saidCodes = []
        let numericRefused = false
        for (let node = status, i = 0; i < 9 && node && typeof node === "object" && !Array.isArray(node); i++, node = node.data) {
          for (const c of [node.code, node.error?.code, node.detail?.code]) {
            if (typeof c === "string" && c.trim()) saidCodes.push(c.trim())
            if (c !== undefined && c !== null && !(typeof c === "string" && c.trim() === "")) {
              const n = codeOf(c)
              if (!Number.isNaN(n) && n !== 200) numericRefused = true
            }
          }
          // And the codes under error/detail one wrapper deeper — the walk
          // the refusal readers make: a word at error.detail.code was read by
          // the check-in and not here, so the card offered a claim the
          // check-in called 「今天已领」 (2026-12-20 review).
          for (const c of deepCodes(node)) {
            if (c.word) saidCodes.push(c.word)
            if (!Number.isNaN(c.number) && c.number !== 200) numericRefused = true
          }
        }
        const refusedWord = saidCodes.some((c) => expiredWord(c) || restrictedWord(c))
        const statusRefused = Boolean(status) && (Boolean(refusalWithin(status)) || numericRefused || refusedWord || Boolean(policyRefusal(status)))
        // The state may sit one or more `data` wrappers down; the deepest
        // object that still is one is the state's own body (a boolean data
        // is the state itself and is not descended into).
        const data = statusRefused ? undefined : status?.data && typeof status.data === "object" && !Array.isArray(status.data) ? unwrapped(status) : status?.data
        // The state itself has to be said: a boolean, or an object naming one
        // of the four spellings the vendor's client reads. A plain `{}` names
// nothing, and drawing the vendor's words over it offered a claim
        // the account may not have. An array is "an object" too, and is not a
        // state either.
        // A claim word beside a false boolean is the vendor contradicting
        // itself; the word is the one thing that says the day is gone
        // ({code:"already_claimed", isSigned:false} drew 「现在可以领」 and the
        // click answered 400 — 2026-11-27 review).
        // Every code the wrapper chain states, not just the two errorCodeOf
        // reaches: a claim word two `data` levels down is still the vendor's
        // word, and an expiry or a restriction beside it is not a claim at all
        // (2026-11-27 review: `{code:"already_claimed", error:{code:
        // "account_restricted"}}` was drawn as 「今天已领」).
        const claimWord = saidCodes.some((c) => /^already[\s_-]*claimed$/i.test(c))
        // The day stated open in words beside a true boolean is the same
        // contradiction as a claim word beside a false one, read the other way, and
        // it is answered the same way: the sentence decides. The row used to draw
        // 「今天已领」 from `{isSigned:true, message:"今天还没有签到"}` while the check-in,
        // asking the same sentence through the same list, answered `failed`
        // (2026-12-24 re-review; the card read no words at all before this).
        const state = signStateOf(data)
        // A refusal in this same body stops the prose from deciding anything. The
        // boolean may still be shown — `isSigned` is the vendor's own field for the
        // day, and the row answers "is today claimed", not "did the last request
        // work" — but a sentence beside 「系统繁忙」 is not evidence, and the check-in
        // refuses that body outright, so the two readers must not let one of its
        // sentences flip the row (2026-12-25 review). `refusalSaid` is the words-only
        // half: a bare "try again later" beside a statement does not silence it
        // (ADVICE_WORDS belongs to failureSaid alone).
        const saidRefusal = refusedWord || refusalSaidWithin(status)
        const claimedSaid = claimWord || dayClaimSaid(status)
        const dayOpen = (dayOpenSaid(status) || successDeniedIn(status, SUCCESS_WORD)) && !claimedSaid
        const signed = state === false && claimedSaid && !saidRefusal ? true : state === true && dayOpen && !saidRefusal ? false : state
        if (signed !== null) {
          // Seconds must first be statable, and within what check-in can
          // state: when not (absent, 0, or too large for the calendar to
          // write), there is no moment to report, and the wording and
          // resetsAt are both omitted. The host's when(0) draws 0 as
          // 1970-01-01 rather than treating it as "not said". See
          // checkinWaitSecs and safeTime.
          // The first wait that can be stated: the wrapped body's, the
          // answer's own, the gateway's Retry-After header. One unreadable
          // value does not hide a readable one behind it.
          const secs = checkinWaitSecs(data && typeof data === "object" ? data.retry_after : undefined) ||
            checkinWaitSecs(status?.retry_after) ||
            checkinWaitSecs(headerWaitOf(status))
          const wait = secs ? humanSecs(secs) : ""
          windows.push({
            name: "每日签到",
            ...(secs ? { resetsAt: safeTime(Date.now() + secs * 1000) } : {}),
            display: signed ? (wait ? `今天已领，${wait}后可再领` : "今天已领") : wait ? `今天还没领，${wait}后可以领` : "今天还没领，现在可以领",
            aside: true,
          })
        }

        // Points balance: what the account actually spends. It is a prepaid
        // wallet with no "total" to take a share of, so report it as a wallet
        // reading (balance, magpie's #3950) instead of inventing a
        // percentage. magpie uses it to turn this account from "remaining
        // quota unknown" into known: the routing page says exactly how many
        // points remain instead of ranking the account after known ones. It
        // is not scoped per model — free models during an activity do not
        // spend points now but do once it ends, and at zero points magpie
        // only ranks the account last (spent), it does not refuse it.
        // The window's balance must be understood by both the host and magpie
        // (since magpie 0.1.1790, issue #3950; the 0.1.1822 in an early
        // comment was a version misremembered during review); older versions
        // (such as 0.1.1788) only show it as a text row — the reading is not
        // lost, routing just stays unknown for now.
        if (points.general != null) {
          windows.push({
            name: "点数余额",
            balance: points.general,
            unit: "点",
            display: `${points.general} 点`,
          })
        }

        // Free model activities: until when it is free, and usage when the
        // vendor gave a total. A null remaining_quota means unlimited — it
        // never runs out, so there is no share that can be reported honestly,
        // and the host shows it as a text row. user_quota_limit is the total
        // this activity grants; only with a total are amount/limit the two
        // real numbers "used / total", rather than reporting the remaining
        // as the total. aside means "running out does not stop the account":
        // running out only returns to points billing, and the account keeps
        // working.
        //
        // No models on the window: aside windows do not enter routing
        // (magpie's allowanceOf skips aside/text first), and the GUI has no
        // field to draw; and once the host sees models on any window, it
        // excludes the whole card from quotas.json (quota_last.go's
        // keepLast, "a pool that can't be written down isn't kept"), so the
        // account loses its cross-restart "last reading". The model names are
        // already in the window name.
        if (actsR.status === "fulfilled") {
          const running = runningActivities(actsR.value)
          // The card only fits a few rows, and this answer becomes one JSON
          // line in the host: when the vendor reports too many activities at
          // once, take only the first few — the data must not blow past the
          // host's 32 MiB line.
          const shown = running.slice(0, MAX_ACTIVITY_WINDOWS)
          const named = []
          // The split-echo guard reads every id an activity lists, and both
          // dimensions are the vendor's: 20 activities of 512 ids measured
          // 373 ms of CPU on one card refresh (2026-12-13 review). A split
          // needs at most a few hundred fields in list order — the token is
          // ~130 characters and an encoding three times that — so the scan
          // stops after this many ids in total and the rest are only counted,
          // which is what the card shows anyway.
          let scanBudget = 2048
          // The same question the general reader asks, asked cheaply: 2048
          // fields cost 34 ms through this than 1018 ms through echoesKey, and
          // the fields that could hide a window in escapes or fullwidth
          // characters still go the general way (see runMatcher).
          const holdsRun = token ? runMatcher(token) : () => false
          for (const a of shown) {
            // The token is cut out of the raw id before cleanText truncates
            // it (a 134-character token became 120 characters on the card when
            // the order was reversed), and only the two the name shows are
            // cleaned: an activity can carry a huge model_ids array, and the
            // rest is only counted.
            const rawIds = Array.isArray(a.model_ids) ? a.model_ids.filter((x) => typeof x === "string" && x.trim()) : []
            // a piece of the token is not a model name: the whole-token cut
            // sees nothing in a split, and the two ids the name joins are
            // exactly where a split echo lands. A hit becomes "…" rather than
            // a fragment on the card — for the ids the name shows, and for
            // every id the activity lists: pieces spread over ids past the
            // two shown spell the token too, and this card is the only place
            // they would reach a reader.
            // A whole copy in one id is cut below ("…"); what this reads is
            // the pieces. An id holding a run of the token is left out of the
            // join rather than falling on it: it is cut whichever way this
            // goes, and read in the join its long run would hide the split
            // (LABEL_CHARS is the gap between pieces, not a field's length).
            // The split is the first few hundred ids at most: the token has
            // ~130 characters, and an encoding of it is at most three times
            // that long, so no split reaches past 512 fields in list order.
            const room = Math.max(0, Math.min(512, scanBudget))
            scanBudget -= room
            const pieces = rawIds.slice(0, room).filter((x) => !holdsRun(x))
            if (token && pieces.length > 1 && (splitAcross(pieces.join(""), token) || splitFields(pieces, token))) continue
            const ids = rawIds.slice(0, 2).map((x) => {
              const cutId = cutKey(x, token)
              return echoesKey(x, token) || decodedCarriesKey(x, token) || scrubShapes(cutId, token) !== cutId ? "…" : cleanText(cutId)
            })
            const idCount = rawIds.length
            // Both numbers must be finite: 1e999 is valid JSON but reads as
            // Infinity, and using it for a share yields NaN, making the card

            const capSaid = countable(a.user_quota_limit)
            const cap = Number.isFinite(capSaid) && capSaid > 0 ? capSaid : null
            // named for what it is: `left` would shadow the usage hook's own
            // left() budget function two scopes up, and the next caller of
            // opts() in here would get a TypeError instead of a timeout
            const leftSaid = countable(a.remaining_quota)
            // a negative remaining is the vendor's "no number" sentinel, not a
            // debt: drawn literally it read 「还剩 -1」 and 「已用 501 / 500」
            const quotaLeft = Number.isFinite(leftSaid) && leftSaid >= 0 ? leftSaid : null

            // used is computed only when both numbers are there and agree:
            // when the remaining exceeds the total, the two numbers describe
            // two different things (the vendor reported the pool, not this
            // activity), and subtracting only produces a 0 — the card would
            // say "used 0 / 100" while the vendor says 150 left. Better to
            // state the remaining as given.
            const used = cap != null && quotaLeft != null && quotaLeft <= cap ? cap - quotaLeft : null
            // used is a share (0–100), read literally by the host; a window
            // where no share can be computed omits this field instead of
            // reporting 0% — the host's contract separates the two clearly
            // ("left out: the plugin didn't say, which is no share and not
            // 0%"), and a 0 there says "0% used" when what is true is
            // precisely "there is no share to state". When omitted, this row
            // is drawn as text like the check-in row.
            const share = used != null && cap > 0 ? Math.min(100, Math.round((used / cap) * 100)) : null
            // If the activity's end time (also seconds) is unreadable, omit
            // resetsAt: still report the activity — it is running, it just
            // did not say when it ends (safeTime yields 0).
            const freeUntil = safeTime(secsOf(a.free_until) * 1000)
            const window = {
              name: ids.length ? `免费模型 · ${ids.join("、")}${idCount > 2 ? ` 等 ${idCount} 个` : ""}` : "免费模型",
              ...(share != null ? { used: share } : {}),
              ...(freeUntil ? { resetsAt: freeUntil } : {}),
              // State the total when it is statable: a missing
              // remaining_quota does not mean the activity is "unlimited" —
              // the vendor's user_quota_limit says exactly how much in black
              // and white. Only when both numbers are absent is it
              // "unlimited" (today's shape in production).
              display: quotaLeft == null ? (cap == null ? "免费使用中（不限量）" : `免费使用中，共 ${cap}`) : used == null ? `免费使用中，还剩 ${quotaLeft}` : `免费使用中，已用 ${used} / ${cap}`,
              ...(used != null ? { amount: used, limit: cap } : {}),
              aside: true,
            }
            windows.push(window)
            named.push({ window, ids, idCount })
          }
          // A split echo is not confined to one activity. Spread over enough
          // activities, each holding two or three characters, no activity's
          // own join is long enough for the per-activity check to see — but
          // the card reads the names in activity order, and spells the token.
          // The names that survived the per-activity read are joined in that
          // same order and read for the longest run of the token they carry:
          // a card of 20 activities may spell a long prefix rather than the
          // whole thing, which is still the token to a reader. A hit turns
          // every name into "…", as a split inside one activity already does.
          // The rows stay, the fragments do not.
          const spelled = named.flatMap((r) => r.ids.filter((x) => x !== "…")).join("")
          if (token && (echoesKey(spelled, token) || splitAcross(spelled, token) || splitFields(named.flatMap((r) => r.ids), token))) {
            for (const r of named) {
              if (r.ids.length) r.window.name = `免费模型 · ${r.ids.map(() => "…").join("、")}${r.idCount > 2 ? ` 等 ${r.idCount} 个` : ""}`
            }
          }
        }

        const parts = []
        if (points.general != null) parts.push(`${points.general} 点`)
        if (points.agent != null) parts.push(`Agent ${points.agent} 点`)
        return {
          user: cleanText(username),
          balance: parts.length ? `${parts.join(" · ")} 可用` : "",
          windows,
          // the account's state is still said — it is just not the only thing
          // the card has, and magpie hides the rest behind an error line
          ...(signedOutLive ? { signIn: "expired" } : {}),
        }
      },
    },

    // provider: the catalog refreshes with the account. If unavailable, use
    // the copy in config (catalog.mjs).
    //
    // The host hands over the whole provider (the model table is under its
    // .models), and only that table should go back: host.js uses the hook's
    // return value directly as models, so returning the whole provider makes
    // it list id/name/api as models (measured: with an expired token, 16
    // became 26, with two extra entries, searches and models).
    provider: {
      id: ID,
      async models(provider, options = {}) {
        // `{ auth } = {}` throws on an explicit null, and a provider whose
        // models table came back as an array (the shape the host persists) has
        // no entries to hand back: both are read as "nothing given" rather
        // than throwing out of the hook, which would take the whole provider
        // list down.
        const raw = provider?.models
        // Only model records are handed on: one null or string entry in the
        // user's table would make the host's Promise.all over the model maps
        // throw and take every provider down, and the config hook already
        // drops the same entries.
        // One shape for every road out of this hook, the early returns
        // included: id-named properties dropped (the host's next step on the
        // list is a bracket assignment), and each surviving entry carrying
        // its id, which the host builds the row from and an older save (or a
        // hand-written file) may lack.
        // A clean table is a fresh map (every entry carries its id, no
        // id-named key). A table that is already clean and unfrozen is handed
        // back as the very object the host gave — the host reads a failed
        // fetch by identity (the list it gave back unchanged) — with the
        // fallback marker on it. That is one map the host asked for, edited,
        // and it arrives frozen over an RPC: markTable gives back a copy then.
        const normalized = normalizeModels(raw)
        let given = normalized
        if (raw && typeof raw === "object" && !Array.isArray(raw) && sameTable(raw, normalized)) given = raw
        // What the fallback hands back: the host's own table when it carried
        // nothing a model must not have, else the clean copy — a null entry
        // in the host's table would still throw where the host reads it.
        const safeGiven = given === raw && rawHasOnlyRecords(raw) ? raw : normalized
        // What the host handed in, as it handed it (see the catch below).
        const we = { given: raw }
        const token = tokenOf(options && typeof options === "object" ? options.auth : undefined)
        if (!token || expired(token)) return given
        // the held catalog's key: the credential's generation, not the account
        // name (a replacement token for the same account may no longer be
        // accepted), and outside the try so the catch can drop its entry
        // Keyed by the digest, not the credential: `catalogInFlight`
        // holds its key in module state while a read is pending, and a
        // module-level copy of a token is the one thing this file
        // avoids (2026-12-21 review).
        const who = `${usernameOf(token) ?? ""}\u0000${tokenKey(token)}`
        // What fences a delete or a write back into the cache — the reset
        // generation and this read's place in the account's sequence — spelled
        // out here so the catch below can fence its own delete the same way.
        let readGen = 0
        let readSeq = 0
        try {
          // The app's main process reads the catalog too (its auth-request
          // allowlist includes /v1/codar/models), but in 0.3.17 that read
          // leaves through cloudNetwork.fetchAuth, which posts the request to
          // the sidecar's /api/desktop/cloud-auth-request — api.claw.speedai.com
          // is one of OFFICIAL_HOSTS. The outbound request is the sidecar's Go
          // client with its own UA, not a Node fetch, so this request goes the
          // same way (request() prefers the native transport).
          // The host calls this hook whenever it draws the provider list, and
          // the vendor's catalog changes when it adds a model, not between two
          // renders: one read per account per five minutes, with the answer
          // kept for the renders that follow. A failed read never fills the
          // cache, so the next call asks again.
          // A token with no account name gets no slot: an opaque token cannot
          // be told from another, and two accounts sharing "?" would share a
          // catalog the vendor may one day address per account (2026-11-27
          // review).
          // The key is the credential's generation, not the account name: a
          // replacement token for the same account may no longer be accepted
          // by the vendor, and a five-minute hold keyed on the name alone
          // skipped that check entirely (2026-11-27 review). pasted tokens and
          // short keys are already cut from what reaches this point.
          const named = usernameOf(token)
          // The host asks for a fresh read (Fetch models / Refresh / sync) with
          // options.refresh; the cache is what that flag exists to bypass
          // (2026-12-20 review).
          const force = options?.refresh === true
          const held = named && !force ? catalogCache.get(who) : null
          if (held && Date.now() - held.at < CATALOG_TTL_MS) {
            // a held read is still a use: move it to the end, the same way
            // delete-before-set does on a refresh. Without this, LRU is only
            // true for writes and the account on screen is still first out
            // (2026-12-05 test review).
            catalogCache.delete(who)
            catalogCache.set(who, held)
          }
          let list = !force && held && Date.now() - held.at < CATALOG_TTL_MS ? held.list : null
          // When this read began, and which reset it belongs to: a slower read
          // that started first must not answer as the newer one (the host
          // renders from more than one place, and the callers that carry their
          // own signal never join, so two reads for one account do overlap)
          // (2026-12-22 review).
          const startedAt = Date.now()
          const gen = catalogGen
          if (!list) {
            // only a read that goes to the vendor takes a place in the
            // sequence: a render answered from the cache wrote nothing, and
            // counting it as newer would strand the refresh that is in flight
            // (a forced read beside a cached render of the same account)
            const seq = markCatalogRead(who)
            readGen = gen
            readSeq = seq
            // A caller with its own signal does not join another's read: its
            // cancel is its own, and an abort of the shared read would end
            // everyone's wait (2026-12-21 review).
            const shared = !options?.signal ? catalogInFlight.get(who) : null
            const mine = !shared && !options?.signal ? Symbol("catalog read") : null
            let body
            if (shared) body = shared.read
            else {
              body = request(`${API}${CATALOG_PATH}`, { method: "GET", token, fetchImpl, ...(options?.signal ? { signal: options.signal } : {}) })
              if (mine) catalogInFlight.set(who, { token: mine, read: body })
            }
            try {
              list = catalogOf(await body, token)
            } finally {
              // Identity, not just "I had no shared entry": a reset between
              // the start and this finisher can leave a newer read in the
              // map, and deleting it would drop another caller's dedupe
              // (2026-12-21 review).
              if (mine && catalogInFlight.get(who)?.token === mine) catalogInFlight.delete(who)
            }
            // The key goes to catalogOf so the token is cut out of the raw
            // strings, before their 120-character clean: a record whose id
            // echoes the token is dropped there (an id that has to be renamed
            // is not an id a request can ask for), and a name is cut and kept.
            // Written under the same rule the read uses: an opaque token has
            // no name to key on, so its catalog was never read back and every
            // render asked the vendor again — while the entry still took an
            // LRU slot (2026-12-19 review).
            // A vendor answer that is no list is a refusal or a shape this
            // build cannot read; either way the held list is not an answer the
            // vendor still stands behind. The transport-level 401/403 is caught
            // below, but a refusal spelled inside a 200 body carries no status
            // for signedOut to see, and the dead credential kept answering a
            // model list for the rest of the TTL (2026-12-22 review).
            //
            // Both the delete and the write are fenced by the reset generation
            // and by this read being the account's newest: a read that began
            // before another must neither delete the list that newer read held
            // nor put its own older list back after a newer refusal cleared it
            // (2026-12-22 re-review).
            if (!list && named && gen === catalogGen && isNewestRead(who, seq)) catalogCache.delete(who)
            if (list && named && gen === catalogGen && isNewestRead(who, seq)) {
              if (catalogCache.size >= MAX_HELD_CATALOGS && !catalogCache.has(who)) {
                const oldest = catalogCache.keys().next().value
                if (oldest !== undefined) catalogCache.delete(oldest)
              }
              // delete before set: Map.set on a key that is already there
              // keeps its original position, so a catalog just refreshed for
              // the account on screen would still be the first one evicted,
              // against what the eviction claims to do (2026-12-05 review)
              catalogCache.delete(who)
              catalogCache.set(who, { at: startedAt, list })
            }
          }
          if (!list) throw new Error("the vendor's catalog was not a list")
          // The vendor's catalog has the final say on its own models; entries
          // the user added to this provider themselves (ids not in the
          // embedded catalog) survive the refresh, and the config hook merges
          // the same way. Where each model is sent keeps the address the host
          // already resolved (the api the user may have set, possibly a
          // self-hosted proxy), see apiBase.
          const known = new Set(CATALOG.map((m) => m.id))
          // The live list merges the user's entry onto the vendor's for the
          // same id, the way the config hook does: a price or limit the person
          // changed stays, and the fields they did not touch stay the
          // vendor's. An entry the user added and the vendor does not list
          // still survives; one under an id the embedded catalog knows but the
          // vendor has dropped follows the vendor (2026-12-20 review, README's
          // "a price or limit you changed keeps your value").
          // If the vendor catalog has a record with id `__proto__`, it is an
          // own key after fromEntries/spread (it does not pollute this table),
          // but the host's next step with this list is bracket assignment
          // `out.models[key] = …` — and that writes the prototype. No model is
          // named that, so dropping it costs nothing (see noMagicKeys).
          // What a live record states beyond the catalog file's fields (the
          // vendor's rate) reaches the host here: modelOf carries it, and
          // only this hook's answer is read for it (host.js's config-model
          // path copies its own key list, which has no rate).
          const vendor = modelsOf(list, (id) => apiBase(provider, id))
          // The config hook's table for each embedded id is what the host
          // hands back as `given.models`; it is the base the diff below is
          // taken against, so only the leaves the person changed are merged.
          const base = new Map(CATALOG.map((m) => [m.id, modelOf(m, apiBase(provider, m.id))]))
          const pairs = Object.entries(vendor)
          const at = new Map(pairs.map(([id], i) => [id, i]))
          for (const [id, entry] of Object.entries(given)) {
            if (MAGIC_KEYS.has(id)) continue
            if (at.has(id)) {
              const baseEntry = base.get(id)
              // A row still naming the gateway the plugin wrote is not the
              // person's edit of an address: they moved the provider, and this
              // is where that address is kept. Read as an edit it pinned the
              // vendor's gateway onto every live record, past the proxy they
              // set (2026-12-22 review).
              const asked = dropOwnAddress(entry)
              // a row with no base to diff against is the host's own copy too:
              // its stamps would otherwise ride into the live record (2026-12-22
              // re-review)
              const edits = baseEntry === undefined ? stripHostStamps(asked) : diffAgainst(asked, baseEntry)
              pairs[at.get(id)] = [id, edits === undefined ? vendor[id] : mergeModel(vendor[id], edits)]
            } else if (!known.has(id)) pairs.push([id, stripHostStamps(dropOwnAddress(entry))])
          }
          const merged = noMagicKeys(Object.fromEntries(pairs))
          // The records read together: a token split into pieces narrower
          // than a window, each with a label of its own, leaves no record
          // carrying a run — but the pieces in order are the token, and it
          // takes three of its runs from different parts to say so (see
          // splitAcross). Dropping every name (they fall back to their ids)
          // is the cost of finding one.
          //
          // It is asked of the merged set on every call, and that is not
          // wasteful: echoesIn's last question (splitAcross) reads the names
          // *across* entries, so a token split between one of the vendor's
          // names and one of the user's own is only visible to a scan of both
          // together. Answering it once per catalog fetch and caching the
          // boolean would miss exactly that case (2026-11-29 review). It is
          // ~2 ms on a card refresh; the check is what keeps a credential out
          // of a model name.
          // The names are scanned as one list, because the split echo
          // spans entries, so the memo's key must stay the whole list:
          // caching one answer per name would have missed that case
          // (2026-11-29 review, kept through the memo 2026-12-21).
          // One table, two owners, and the live road is the one magpie renders.
          // The config hook asks `unservableRow` of this table since 2027-01-01;
          // this road asked only echoesIn, which never reads modelCredential and
          // has no length bound, so an AWS-shaped key was served whole at any
          // length and a credential parked past the 8192-character reach was
          // served whole too (2027-01-01 review). The answers stay the catalog's
          // own two, so a name costs a word and an id costs the record: an id no
          // request can ask for drops the row, and a name that carries one falls
          // back to that id — which is why the id is gated FIRST, or the rename
          // would write the credential it is removing.
          for (const [k, m] of Object.entries(merged)) {
            const named = typeof m?.id === "string" && m.id.trim() ? m.id : k
            if (unservableRow(k, named)) delete merged[k]
          }
          if (
            echoesIn(Object.values(merged).map((m) => String(m?.name ?? "")), token) ||
            Object.values(merged).some((m) => unservableRow(String(m?.name ?? "")))
          ) {
            // A new object per renamed row, not `m.name = m.id`: the entries
            // the user added are the host's own objects, and this file's
            // comment says they can arrive frozen over an RPC. Writing one
            // threw, the catch handed the host back the table it came with,
            // and the credential the rename exists to remove went out under
            // the model names (2026-12-22 review).
            for (const [k, m] of Object.entries(merged)) {
              if (m && typeof m === "object") merged[k] = { ...m, name: String(m.id ?? k) }
            }
          }
          return merged
        } catch (e) {
          // A credential the vendor has refused must not keep a five-minute
          // catalog alive: the next ask would list models for a sign-in that
          // is already dead, and the re-login mark would be the only thing
          // missing (2026-11-29 review).
          // the same fence: a dead sign-in clears the list only if this read
          // is the account's newest and no reset has happened since it began
          if (signedOut(e) && readGen === catalogGen && isNewestRead(who, readSeq)) catalogCache.delete(who)
          // The host asks the same question its own way: the table it handed
          // in is a JSON copy (`given !== we.given`), so a hook that gave it
          // back after a failed fetch would not read as a fallback. Hand back
          // the copy the host gave and it does — magpie then keeps the list
          // it had instead of replacing the account's models with the
          // embedded catalog over an outage. The marker says why for a host
          // that reads it; the identity is what keeps the fallback a fallback.
          return markFallback(safeGiven)
        }
      },
    },

    // Chat request headers: the desktop sidecar is a Go client, so the only
    // extra is a UA. Add the same one here so the gateway sees the same
    // client the app itself presents.
    //
    // This hook runs on **every** provider's requests (host.js filters only
    // on "is it a function", not on provider; the qoder plugin's comment
    // also says "Every plugin's hook sees every provider's requests"). If
    // the request is not for your own provider, do not touch other headers.
    "chat.headers": async (input, out) => {
      // The owner is read inside a try: these are getters over another
      // plugin's provider object, and one that throws would throw out of the
      // provider's request path (the host logs it and keeps the request).
      let owner = ""
      try {
        owner = input?.model?.providerID ?? input?.provider?.info?.id
      } catch {
        return
      }
      if (owner !== ID || typeof owner !== "string") return
      // host.js hands in `{headers: {}}`, but the hook is the one place a
      // missing bag would throw inside another provider's request path; make
      // one instead of assuming it.
      if (!out || typeof out !== "object") return
      if (Object.isFrozen(out) || (out.headers && Object.isFrozen(out.headers))) return
      try {
        if (!out.headers || typeof out.headers !== "object") out.headers = {}
        out.headers["User-Agent"] = UA_SIDECAR
      } catch {
        // A sealed (not frozen) bag throws on assignment, and a throw inside
        // this hook is inside another provider's request path: the host logs
        // it and the request goes out without the UA, which is worse than a
        // header the vendor never required (2026-11-29 review).
      }
    },

    // Keep names the user changed: magpie stores the provider's name in
    // providers.json, and the config hook runs on every start — writing the
    // default back unconditionally would silently undo the rename in the UI.
    // The same goes for provider-level npm/api: the user may point them at
    // their own proxy, and overwriting them means reverting their settings on
    // every start. A value that is not an object is treated as absent; the
    // remaining fields are passed through as they are.
    //
    // models merge entry by entry by id, not by whole replacement: when the
    // user changes one field of one model, the remaining fields (especially
    // provider.npm) must stay — without it, the host resolves the
    // provider-level openai-compatible for this model, and a Claude model is
    // sent over the Chat protocol. The merge reaches into nested objects (see
    // mergeModel): setting only provider.api does not carry npm away.
    async config(config) {
      // The config the host hands over should be {provider:{…}}, but in a
      // misconfigured file provider can be a string or number: assigning a
      // property on a string throws a TypeError, the whole hook fails, and
      // this provider does not exist at startup. If it is not an object
      // (including an array — named properties on an array are dropped by
      // JSON.stringify), replace it with an empty one; the other hooks still
      // get their own copies.
      // The host may hand over no config at all (an explicit undefined), and
      // a loader has a baseURL only when its provider said where to send
      // requests: the address must be read from this config, not from what
      // the host passes the loader.
      if (!config || typeof config !== "object" || Array.isArray(config)) config = {}
      // A frozen or sealed config is copied before anything is written: the
      // hook writes into the object the host hands over (that is how the host
      // reads it back), and assigning onto a frozen one rejected with a
      // TypeError one line before the try that exists for exactly that risk
      // (2026-12-13 review). An extensible one keeps the in-place write.
      if (!Object.isExtensible(config)) config = { ...config }
      const provider = config.provider
      if (!provider || typeof provider !== "object" || Array.isArray(provider)) config.provider = {}
      else if (!Object.isExtensible(provider)) config.provider = { ...provider }
      // Same for the provider entry: an array is also an "object", but named
      // fields written onto it are dropped by JSON.stringify, while index
      // keys ("0", "1") would stay in the user's config file.
      const was = config.provider[ID] && typeof config.provider[ID] === "object" && !Array.isArray(config.provider[ID]) ? config.provider[ID] : {}
      // Each entry's api.url is the address the user set (they may point at a
      // self-hosted proxy), otherwise the vendor gateway: what is written to
      // config is the truth — the host on that path already takes cfg.api
      // anyway (see apiBase's comment); this only avoids leaving an address
      // in the file that disagrees with the provider-level api. The address
      // is normalized by baseURL under the same rule as the live path: the
      // host composes requests on the config path with this cfg.api (when
      // the models hook does not refresh — not signed in, expired token — it
      // returns as-is, and this table is what requests use), and leaving
      // ".../v1//" or surrounding whitespace composes
      // ".../v1//chat/completions".
      const api = baseURL(was.api)
      const models = modelsOf(CATALOG, api)
      // The loader's address, as magpie's pluginRequestBase reads it
      // (plugins.go): the loader's baseURL, else the model's own URL, else
      // the provider's api — and then pluginFetch joins the SDK's request
      // path with magpie's "/v1" taken off it, so "/v1/chat/completions"
      // and "/v1/messages" both go under the base as "/chat/completions" and
      // "/messages". The loader answers the provider's address as it is
      // written down, "/v1" included: an OpenAI client joins
      // "/chat/completions" onto it and asks ".../v1/chat/completions", and
      // an Anthropic one's "/v1" is taken off the same way, so both arrive
      // at ".../v1/..." rather than ".../v1/v1/...". Answering the bare base
      // put the OpenAI client's request at "/chat/completions", which nginx
      // answers with a 405 page (issue #3, measured 2026-11-16). Read it in
      // magpie's internal/provider/plugins.go (pluginRequestBase, pluginFetch).
      loaderBase = api
      // Two owners of "where does this model's traffic leave from", and they are
      // not the same owner: `apiBase` (lib/internal.mjs) answers a model's own
      // address, per model, and this field answers the provider once for all of
      // them. Which of them magpie's host reads first is asserted above from
      // `pluginRequestBase`'s order — and that order cannot be re-read on this
      // machine any more (there is no `assets/kernel.js` in the installed app,
      // 2026-12-31 review), so a person's per-model relay is honoured on the
      // roads this package runs and is *unmeasured* on the host's own road.
      // Neither candidate change is free, which is why nothing was changed here:
      // dropping `baseURL` when the table holds a hand-written address returns
      // the bare-host spelling for the plugin's own chat rows and re-opens
      // issue #3's 405, and making `apiBase` ignore a model-level address deletes
      // the reason that rule was written. The divergence is pinned by a row in
      // `test/plugin.test.mjs` as measured, not as correct, and named in
      // CONTRIBUTING.md's known unknowns.
      // If models itself is not an object (an array is also an "object" but
      // yields no model by id), treat it as absent.
      const own = was.models && typeof was.models === "object" && !Array.isArray(was.models) ? was.models : {}
      // Spreading brings along same-named own keys from the catalog
      // (`__proto__`) — spread uses CreateDataProperty, the key stays own and
      // the prototype is untouched, so `merged` ends up with an extra model
      // named `__proto__`. The host reads this table via bracket assignment
      // `out.models[key] = …`, and that is what writes the prototype (see
      // mergeModel's comment and the models hook's sibling entry). The
      // catalog is our own file and has no such id today; this check stays so
      // that the day the catalog is regenerated will not either.
      const merged = noMagicKeys({ ...models })
      for (const [id, m] of Object.entries(own)) {
        // A non-object entry is not a model: when building provider info the
        // host spreads every model one by one (host.js's info, reads
        // m.id/m.provider), and one null throws, failing the whole RPC — all
        // providers disappear from the list, not just this entry. An array is
        // also an object but likewise not a model; drop it too.
        if (!m || typeof m !== "object" || Array.isArray(m)) continue
        // id is a hand-written key in JSON and could be `__proto__` too:
        // `merged["__proto__"] = m` writes this model table's prototype, not
        // a model — round seven blocked keys of the same name as model
        // fields in mergeModel, and this is its sibling entry (the merge
        // happens one level above the models). No model is named any of
        // these, so dropping them costs nothing.
        if (MAGIC_KEYS.has(id)) continue
        // A hand-written entry can omit id — the key is the id. The host
        // reads m.id when building the row, and an undefined id is a model
        // with no name; fill in the key rather than dropping the entry,
        // because the user wrote the model they wanted.
        // the same rule as the models hook: an address the plugin wrote is not
        // the person's edit, so a re-pointed provider moves it (2026-12-22)
        // Both arms drop first. The vendor-only row — a model the vendor added
        // after the last `catalog.mjs` regeneration, which magpie has already
        // picked — has no record to merge into, and the first cut handed it back
        // verbatim: the address on it is the one *this plugin* wrote on an
        // earlier run, so the config file kept saying the gateway under a
        // provider the person had re-pointed, while the models hook moved the
        // very same row (2026-12-31 review — the comment above this line promises
        // "the same rule as the models hook", and no row used a non-catalog id).
        const entry = models[id] ? mergeModel(models[id], dropOwnAddress(m)) : dropOwnAddress(m)
        merged[id] = typeof entry?.id === "string" && entry.id.trim() ? entry : { ...entry, id }
      }
      // A hand-written entry can *be* the credential: a token pasted into a model
      // field, or the debug row somebody left in the file. The vendor road has
      // refused such a record since 2026-12-20, and the arm below has avoided a
      // *name* that repeats the key — but nothing ever asked the config file's own
      // table, so the value went out as a model id, was served as a model name, and
      // reached the card, `magpie models` and whatever the person pastes into an
      // issue (2027-01-01 review). The rename was not the guard: it renames to
      // `String(m.id ?? k)`, which is the same credential when the id holds it.
      // One gate for both roads, and it costs the model, not the provider.
      for (const [k, m] of Object.entries(merged)) {
        const named = typeof m?.id === "string" && m.id.trim() ? m.id : k
        // Two questions, because a re-review (2027-01-01) walked the doors the shape
        // gate alone left open. Length first: `catalogCredentialShaped` reads the
        // first MAX_SCRUB_CHARS characters, so a credential parked behind a wall of
        // padding was invisible to it — and no model id or display name is anywhere
        // near 512 characters, so the length that hides the shape is itself the reason
        // to drop the row.
        // The door this cannot close is stated rather than guessed at: an *opaque*
        // token pasted as a model id has no shape and no length that says so, and the
        // one gate that could name it — `echoesKey` against the account's current key
        // — has nothing to work from here, because the credential lives in
        // `plugin-auth.json`, which the host passes to the auth hooks and not to
        // `config`. The vendor road does have the key and asks it.
        const nameText = String(m?.name ?? "")
        if (unservableRow(k, named, nameText)) delete merged[k]
      }
      try {
        config.provider[ID] = {
          ...was,
          name: typeof was.name === "string" && was.name ? was.name : "科搭 Codar",
          npm: typeof was.npm === "string" && was.npm ? was.npm : OPENAI,
          api,
          models: merged,
        }
      } catch {
        // A sealed or frozen config is the host's to keep: the write is the
        // only thing that can fail here, and a throw would take the whole
        // provider list down at startup (2026-11-29 review). Nothing is
        // written, which is what a frozen object asked for.
      }
      // The host may read this hook's answer instead of its own object, and
      // one that returned nothing handed it `undefined` (2026-11-29 review).
      // Both readings are satisfied by handing back what was edited.
      return config
    },
  }
  return plugin
}

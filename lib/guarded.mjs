// guarded.mjs: the ordinary fetch the plugin falls back on, without the hop
// its proxy refuses.
//
// The plugin reaches the vendor two ways: through the Go proxy, whose client
// follows a redirect only on the host and port the request started on
// (native/cmd/codar-proxy/main.go, checkRedirect), and through the ordinary
// fetch it falls back on where there is no proxy — no build for the platform,
// a proxy that did not start. Only the first was guarded. fetch follows any
// Location and carries the headers it was given, and the plugin writes the
// account's credential into Authorization (or X-Api-Key) on every request, so
// a redirect from an address to a second host took that credential there. A
// synthetic sink received it on 2026-08-16.
//
// guardedFetch is fetch with the proxy's rule: a redirect off the origin the
// request started on is not followed, and is returned to the caller as the
// answer it is — the same shape, so a refusal still reads as a refusal. The
// origin includes the port, so another port on the vendor's own name is another
// service and is refused too. At most four hops, as the proxy allows. A body
// that cannot be sent twice (a stream, a FormData fetch would encode again)
// stops at the redirect: re-sending it would send a request that is not the
// one the caller made. A string or bytes body is sent again as it was.
//
// Every request goes through a transport: the runtime's fetch unless a test
// names its own. The guarded fetch never lets fetch choose a hop: each request
// carries the manual redirect mode, the hops the rule allows are sent one at a
// time, and any other redirect is the answer.
//
// The runtime's fetch (runtimeTransport) is where the guard ends. Node 24.22.1
// answered a 302 with the hop it followed for some calls to fetch made inside
// a function, depending on statements elsewhere in it; the shape it answered
// as an answer there is the one below, and a Request carries the mode whatever
// the code around the call. The tests name their own transport over loopback,
// where the rule itself is pinned; the runtime's fetch is not asked to prove
// itself, and a test does not pin what a runtime decides to do with a Request.

// four is the proxy's own line: its checkRedirect refuses when five requests
// were already made (main.go), which is four hops past the first. Allowing a
// fifth hop would send one more request than the proxy ever would — the drift
// this module exists to close.
const MAX_HOPS = 4

// A string or bytes body is the same request however often it is sent. A body
// a caller handed over once (a stream, a FormData fetch would encode again)
// is not, and a hop is not taken for it.
const replayable = (body) => body == null || typeof body === "string" || body instanceof ArrayBuffer || ArrayBuffer.isView(body)

// async so that every failure is a rejection: the contract below is "a
// rejected promise, not a synchronous throw", and only wrapping the whole body
// can keep it — take() can throw on an untakeable Request, and building the
// request from an invalid header throws later still (2026-12-05 review).
export const guardedFetch = async (url, init = {}, options = {}) => {
  // The address is taken as fetch takes one: a string, a URL or a Request. A
  // Request keeps its own method, headers and body — and its address is what
  // is sent, with the parts it wrote as the init: the URL alone would send a
  // request without its method, its headers and its body.
  const taken = take(url, init)
  if (plainOffMachine(options.origin ?? taken.url)) {
    // a rejected promise, not a synchronous throw: every caller awaits this
    // as it awaits fetch, and a throw out of a non-async call would escape the
    // rejections a caller handles (2026-11-28 review)
    return Promise.reject(new TypeError("明文 http 只允许本机地址（127.0.0.1 / localhost）：请把地址改成 https，或让本机网关监听 loopback"))
  }
  const origin = originOfAddress(options.origin ?? taken.url)
  // An http(s) origin is held to the rule — https for the vendor's own
  // addresses, http because a user may write a plain-http chat base (a local
  // gateway on a loopback port) and that request carries their key: handing
  // http to the transport with the caller's mode was a path where a redirect
  // took the credential off its origin. Anything else — an address fetch
  // cannot resolve, a scheme that is not http(s) — is the caller's own, and
  // fetch answers its own error for it. `origin` is the test's own origin,
  // `transport` the test's own fetch (see the note above): the plugin sets
  // neither.
  if (origin === null) return direct(options, taken.url, taken.init)
  return follow(taken.url, taken.init, { ...options, origin })
}

// take is the address and init fetch would send: a string or a URL with the
// init as given, a Request as the Request itself holds them. Init overrides
// the Request only where it states a value, as fetch does.
const take = (url, init) => {
  if (!(url instanceof Request)) return { url: String(url), init }
  // A Request's own method, headers and body, and the init's where it states
  // them, as fetch takes one. Building a Request from a Request reads its
  // body, so the body is taken here, once: the bytes where the Request holds
  // bytes, and its stream where it does not (a stream body is sent once, as
  // given, and a hop is not taken for it).
  const said = new Request(url)
  const wrote = (k) => Object.hasOwn(init, k) && init[k] !== undefined
  // An init that states headers states the whole collection: fetch replaces
  // the Request's, it does not merge. Merging kept an Authorization the
  // caller meant to drop, and an Accept it never wrote.
  const headers = wrote("headers") ? new Headers(init.headers) : new Headers(said.headers)
  const body = wrote("body") ? init.body : said.body ?? undefined
  const signal = wrote("signal") ? init.signal : said.signal
  const sends = { ...(signal ? { signal } : {}), ...(body === undefined ? {} : { body }) }
  return { url: said.url, init: { method: wrote("method") ? init.method : said.method, headers, ...sends } }
}

// PROXYLESS is the instruction that keeps a request off a proxy the environment
// names. Bun's global fetch follows HTTP_PROXY/HTTPS_PROXY/ALL_PROXY (measured
// 2026-12-25 on 1.4.4: a loopback request reached the listener the environment
// named, and only the second fetch argument — not the same property on a Request —
// put it aside), while Node's ignores the environment and the property alike. The
// sidecar this plugin mirrors reaches every official host directly (main.go's
// applyProxyPolicy), so the fallback road must not take another: before this, the
// same check-in left through a proxy when no proxy build was there for it and
// direct when the build was.
const PROXYLESS = { proxy: false }

// runtimeTransport is the runtime's fetch, given the request as a Request so
// the redirect mode is the one the request was built with — and the proxy
// instruction as fetch's second argument, which is where a runtime reads it.
const runtimeTransport = (url, init) => fetch(new Request(url, init), PROXYLESS)

// direct asks a transport for this request with the proxy environment set aside.
// A supplied transport — the host's fetch, a test's loopback one — is a
// fetch-shaped function and reads the instruction from its init; the runtime's own
// is asked above, where the Request and the second argument are separate (2026-12-25
// review).
const direct = (options, url, init) => (options.transport ? options.transport(url, { ...init, ...PROXYLESS }) : runtimeTransport(url, init))

// originOfAddress is the serialized origin of an http(s) address, or null
// when its scheme is not one (compared after URL parsing, which reads the
// case of a scheme the way a browser does: HTTPS: is https:) or the address
// itself is not one fetch could resolve. An address fetch cannot parse is
// not guarded either: fetch answers its own TypeError.
const originOfAddress = (address) => {
  try {
    const parsed = new URL(address)
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.origin : null
  } catch {
    return null
  }
}

// isLoopbackName is the set of addresses a local gateway can be reached at:
// "localhost" and the loopback literals. A name that merely resolves to
// loopback is not one of them — the check is on the name, so a DNS answer
// cannot move the request somewhere else after this read.
const isLoopbackName = (host) => host === "localhost" || host === "[::1]" || /^127(?:\.\d{1,3}){3}$/.test(host)

// PLAIN_OFF_MACHINE is the one address the guard refuses outright. Plain http
// was let through for "a local gateway on a loopback port", and the code did
// not check the port's host: a chat base typed as http://<somewhere else>
// sent the account's token or the user's API key in the clear (2026-11-28
// review). The comment described the threat model; this is what enforces it.
const plainOffMachine = (address) => {
  try {
    const parsed = new URL(address)
    return parsed.protocol === "http:" && !isLoopbackName(parsed.hostname)
  } catch {
    return false
  }
}

// follow is the rule: the first answer, then a hop only to the origin the
// request started on, and only for a body that can be sent again. It is a
// chain of answers: hopOn is given each one and starts the request that
// follows it, over the caller's transport or the runtime's. A bytes body is
// taken once, before the first request, so a caller changing its array while
// the first answer is pending cannot change what a later hop carries.
const follow = (url, init, options) => {
  const once = snapshot(init)
  return hopOn({ at: url, hops: 0, init: once, options, res: direct(options, url, requestOf(once, once.body, once.method)) })
}

// hopOn hands the answer it is given to the step that reads it. That step
// (inHopOf) is the whole of the decision, written in one expression each: the
// note at the top says what that protects.
const hopOn = (s) => s.res.then((res) => inHopOf(s, res))

// REDIRECTS is the set Go's client follows (net/http's redirectBehavior:
// 301, 302, 303, 307, 308). Every other 3xx — 300, 304, 305, 306 — is
// returned as the answer there, so it is returned here too: reading any 3xx
// as a hop followed a 300 and a 304 the proxy would have handed back, the
// same kind of drift MAX_HOPS closes.
//
// Inside the set the two roads agree on every case, including the one fetch
// would handle differently: Go follows a 307/308 only when it can send the body
// again (a request built from a reader with GetBody), and the proxy's own body
// is an io.NopCloser with no GetBody, so it stops there and hands the 307 back.
// This fallback used to re-send a string body and follow — and the claim written
// here, that "both answers reach the plugin as a refusal either way", was false:
// measured 2026-12-31, a 307 from /v1/login whose Location answers 200 made the
// fallback send the POST twice and hand `login` a token, while the proxy answered
// 307. So the fallback stops at a 307/308 that would have to replay a body, which
// is the transport this module exists to mirror; a 307/308 on a bodiless request
// still follows, because so does Go's client. The replay also repeated a write
// the first request had already performed, which no reading of the platform
// semantic asks for.
//
// The other divergence is in the answer's shape, not in what is followed:
// `checkRedirect` in the proxy follows a Location only on the host and port
// the request started on, so a cross-origin 301/302 comes back to the plugin
// as a 502 "refused"; here hopOf answers null for the same target and the 3xx
// itself is returned. Neither sends the credential anywhere, and every caller
// reads both as a refusal, so the difference is only what a bug report sees.
const REDIRECTS = new Set([301, 302, 303, 307, 308])

const inHopOf = (s, res) => REDIRECTS.has(res.status) && s.hops < MAX_HOPS
  ? inHop(s, res, hopOf(s.options.origin, s.at, res.headers.get("location")))
  : s.res

// inHop sends the hop as fetch sends one. A 303 asks the Location for a GET
// with no body, unless the request was already a GET or a HEAD; a 301 or a
// 302 does that only after a POST (fetch leaves every other method alone).
// 307 and 308 keep the method and the body — and that is exactly the case the
// proxy cannot replay, so this road stops at it too (see REDIRECTS above). A
// bodiless 307 follows as Go's client does. The redirect's own body is not the
// answer, so it is cancelled rather than left for a connection to hold.
const needsReplay = (status, body) => (status === 307 || status === 308) && body != null
const inHop = (s, res, next) => next === null || needsReplay(res.status, s.init.body)
  || !(turnOf(res.status, s.init.method) || replayable(s.init.body))
  ? s.res
  : hopOn({
    ...s,
    at: next,
    hops: s.hops + 1,
    init: turnOf(res.status, s.init.method) ? getOf(s.init) : s.init,
    res: cancelBody(res) && direct(s.options, next, turnOf(res.status, s.init.method) ? getOf(s.init) : requestOf(s.init, s.init.body, s.init.method)),
  })

// turnOf says whether a redirect asks for a GET with no body, as fetch reads
// it: a 303 unless the request was a GET or a HEAD, and a 301 or 302 after a
// POST only.
const turnOf = (status, method) => {
  const m = String(method ?? "GET").toUpperCase()
  return (status === 303 && m !== "GET" && m !== "HEAD") || ((status === 301 || status === 302) && m === "POST")
}

// cancelBody cancels the redirect's own body. The cancellation is queued
// before the hop's request, so a transport that reads the cancelled stream
// sees it cancelled rather than locked; it answers true either way.
const cancelBody = (res) => {
  try {
    res.body?.cancel?.().catch(() => {})
  } catch {}
  return true
}

// requestOf is the init as it is sent, with the manual redirect mode. A body
// read from a Request is a stream, and the Request constructor refuses a
// stream body without duplex.
const requestOf = (init, body, method) => ({
  ...init,
  ...(body === undefined ? {} : { body }),
  method,
  redirect: "manual",
  ...(body instanceof ReadableStream ? { duplex: "half" } : {}),
})

// getOf is the init a hop to a GET asks with: no body, and none of the
// headers that describe a body. Fetch removes the same set — a length, a
// type, a content encoding, language or location — for a request that no
// longer has one.
const BODY_HEADERS = ["content-length", "content-type", "content-encoding", "content-language", "content-location"]
const getOf = ({ body: _b, duplex: _d, ...init }) => {
  const headers = new Headers(init.headers)
  for (const h of BODY_HEADERS) headers.delete(h)
  return { ...init, headers, method: "GET", redirect: "manual" }
}

// snapshot is the init with a bytes body copied: an ArrayBuffer and a Buffer
// both share their memory with the caller, and a DataView has no slice, so
// every bytes body is copied through a Uint8Array over the view's own bytes.
const snapshot = (init) => {
  const body = init.body
  if (body == null || typeof body === "string") return init
  if (body instanceof ArrayBuffer) return { ...init, body: body.slice(0) }
  if (!ArrayBuffer.isView(body)) return init
  return { ...init, body: new Uint8Array(body.buffer, body.byteOffset, body.byteLength).slice() }
}

// hopOf is the address of the one hop a redirect away from current may take,
// or null when it may not be taken. The origin is where the request started,
// port included, so another port on the vendor's own name is another service;
// a Location that only closes a fragment, or resolves back to the request
// itself, is not a new request. A Location that writes a user in its
// authority is no hop either: the origin ignores userinfo, so the URL parser
// reads "https://someone@vendor" as the vendor, and the request would carry
// whatever that user name means in a cookie or a credential store.
// mapsAuthority says whether a Location names a host that only the platform's
// IDNA mapping can turn into the vendor's: "https://ａpi…" reaches the WHATWG host
// "api…" and Go's host "ａpi…", which is not a name it can dial. The authority is
// read off the raw header, because the parsed URL has already folded the mapping
// away — and *only* the authority. A "//" that is not after a scheme is not the
// start of an authority: "/a//下一" is a path with an empty segment in it, which
// net/url parses (and escapes) and follows, so scanning the whole header for a
// double slash refused a hop this road alone refused (2026-12-31 re-review, the
// lane that read the fix for drift and found it had invented a new one). A *path*
// holding non-ASCII characters is something else entirely: Go escapes those, so
// only the authority is held to ASCII here.
const mapsAuthority = (location) => {
  const raw = String(location ?? "")
  const mark = raw.startsWith("//") ? 0 : /^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(raw) ? raw.indexOf("//") : -1
  if (mark < 0) return false
  const rest = raw.slice(mark + 2)
  const end = rest.search(/[/?#]/)
  return /[^\x21-\x7e]/.test(end < 0 ? rest : rest.slice(0, end))
}

export const hopOf = (origin, current, location) => {
  const absolute = location == null ? null : safeURL(location, current)
  const base = safeURL(current, current)
  const root = safeURL(origin, origin)
  const here = absolute !== null && base !== null && absolute.pathname === base.pathname && absolute.search === base.search
  // A trailing dot is the same host to a resolver, and the proxy cuts one
  // before it compares (main.go's requestHost and checkRedirect), so a
  // Location spelled "api.claw.speedai.com./v1/x" is a hop there and was
  // refused here — the fallback returned the 3xx where the proxy followed it
  // (2026-12-22 review). Compare the origin with the dot cut, not the string.
  const cutDot = (v) => String(v).replace(/\.$/, "")
  const same = absolute !== null && base !== null && cutDot(absolute.origin) === cutDot(base.origin)
  // Any authority that writes an `@` names a user, including the empty one
  // the URL parser folds to "" — the proxy refuses that shape too
  // (`req.URL.User != nil` in checkRedirect), and reading the parsed fields
  // alone made the fallback follow a hop the proxy refused (2026-12-22 review).
  const named = absolute !== null && (absolute.username !== "" || absolute.password !== "" || namesUser(location))
  // The Go proxy refuses a Location that names a port at all: its origin (an
  // official host) has none, so a portful name is another service. The URL
  // parser folds a default :443 away, so the port is read off the raw
  // Location's authority, not the parsed URL.
  const portful = absolute !== null && root !== null && root.port === "" && namesPort(location)
  // An address that only the platform's parser can read is not an address.
  // net/url refuses to parse a URL holding an ASCII control character, and Go
  // does not fold a full-width or ignorable code point into an ASCII host name,
  // while WHATWG deletes a tab in the middle of an address and maps "ａpi…" to
  // "api…" — so one `Location` header meant a hop this road followed to a 200
  // where the proxy answered 502 (2026-12-31 review, measured against main.go's
  // own checkRedirect through a scripted upstream). Read the raw header for the
  // control characters: after parsing, the tab is already gone. A non-ASCII host
  // is read off the parsed URL, because that is where the mapping shows.
  const unreadable = (location != null && /[\u0000-\u001f\u007f]/.test(String(location))) || mapsAuthority(location)
  // The request's own origin is compared the way the hop is: a chain that has
  // already stepped onto a trailing-dot spelling of the vendor's host is
  // still on that vendor's origin, and comparing the raw strings refused the
  // second hop the proxy followed (2026-12-22 re-review). The origin passed in
  // is read as a URL too, so its case and default port are not the caller's
  // problem.
  const from = root !== null ? root.origin : String(origin)
  return here || unreadable || !same || named || portful || cutDot(base.origin) !== cutDot(from) ? null : absolute.href
}

// namesPort says a Location writes a port in its authority, whether it names
// a scheme or is protocol-relative ("//host:443/x" inherits the scheme and
// still writes the port the Go proxy would refuse).
const PORT = /^(?:[a-zA-Z][a-zA-Z0-9+.-]*:)?\/\/([^/?#]*)/
const namesUser = (location) => {
  const m = PORT.exec(String(location).trim())
  return m ? m[1].includes("@") : false
}
const namesPort = (location) => {
  const m = PORT.exec(String(location).trim())
  if (!m) return false
  const authority = m[1].replace(/^.*@/, "") // userinfo is judged separately
  if (authority.startsWith("[")) return /\]:\d+$/.test(authority) // IPv6 host
  return /:\d+$/.test(authority)
}

const safeURL = (location, current) => {
  try {
    return new URL(location, current)
  } catch {
    return null
  }
}
